import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_SEGMENTED_SELECTORS,
  attachSlidingIndicator,
  detachSlidingIndicator,
  syncSlidingIndicator,
  triggerThemeToggleFeedback,
  initMotionSystem,
  prefersReducedMotion,
} from '../public/js/motion.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// ============================================================================
// 1. Static Contract & Asset Wiring Verification
// ============================================================================

test('Motion system exports, index.html stylesheet wiring, app.js hooks, and reduced-motion rules are intact', () => {
  assert.equal(typeof attachSlidingIndicator, 'function');
  assert.equal(typeof detachSlidingIndicator, 'function');
  assert.equal(typeof syncSlidingIndicator, 'function');
  assert.equal(typeof triggerThemeToggleFeedback, 'function');
  assert.equal(typeof initMotionSystem, 'function');
  assert.equal(typeof prefersReducedMotion, 'function');
  assert.ok(Array.isArray(DEFAULT_SEGMENTED_SELECTORS));
  for (const sel of ['.ios-seg', '.ios-segmented', '.mg-subtabs', '.mg-edit-tabs', '.ac-seg']) {
    assert.ok(DEFAULT_SEGMENTED_SELECTORS.includes(sel), `Expected selector ${sel} in DEFAULT_SEGMENTED_SELECTORS`);
  }

  const indexHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const iosGlassIdx = indexHtml.indexOf('/styles/ios-glass.css');
  const motionCssIdx = indexHtml.indexOf('/styles/motion.css');
  assert.ok(iosGlassIdx > 0, 'index.html must load ios-glass.css');
  assert.ok(motionCssIdx > iosGlassIdx, 'index.html must load motion.css right after ios-glass.css');

  const appJs = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  assert.match(appJs, /id="topbarModeSlider"/, 'app.js must render #topbarModeSlider inside #topbarModeSwitch');
  assert.match(appJs, /function syncTopbarModeSlider/, 'app.js must define syncTopbarModeSlider');
  assert.match(appJs, /initMotionSystem\(\)/, 'app.js must initialize the global motion system');
  assert.match(appJs, /id="sidebarAiPane"/, 'app.js must label #sidebarAiPane');
  assert.match(appJs, /hn-pane-slide-from-left/, 'app.js must trigger directional sidebar pane transitions');
  assert.match(appJs, /hn-view-enter-from-right/, 'app.js must trigger directional view cross-slide transitions');

  const settingsJs = fs.readFileSync(path.join(ROOT, 'public/js/views/settings.js'), 'utf8');
  assert.match(settingsJs, /hn-tab-content-enter/, 'settings.js must animate #csContentBody on tab switch');

  const motionCss = fs.readFileSync(path.join(ROOT, 'public/styles/motion.css'), 'utf8');
  assert.match(motionCss, /\.topbar-mode-slider::before/, 'motion.css must define Chat gradient layer ::before');
  assert.match(motionCss, /\.topbar-mode-slider::after/, 'motion.css must define Panel gradient layer ::after');
  assert.match(motionCss, /@keyframes hnModeIconPop/, 'motion.css must define tactile mode icon pop animation');
  assert.match(motionCss, /\.hn-seg-slider/, 'motion.css must define global .hn-seg-slider');
  assert.match(motionCss, /@media \(prefers-reduced-motion: reduce\)/, 'motion.css must respect prefers-reduced-motion');
});

// ============================================================================
// 2. Real Headless Edge / Chromium CDP Verification
// ============================================================================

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

async function createMotionHarnessServer() {
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/motion-harness.html') {
      const html = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <link rel="stylesheet" href="/styles/tokens.css" />
  <link rel="stylesheet" href="/styles/ios-glass.css" />
  <link rel="stylesheet" href="/styles/model-gateway.css" />
  <link rel="stylesheet" href="/styles/motion.css" />
  <style>
    body { margin: 24px; font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; }
    .row { margin-bottom: 24px; display: flex; align-items: center; gap: 16px; }
    #wrappedSegHost { width: 160px; }
  </style>
</head>
<body>
  <div class="row">
    <div class="topbar-mode-switch has-slider" id="topbarModeSwitch" role="tablist">
      <span class="topbar-mode-slider is-chat no-anim" id="topbarModeSlider" aria-hidden="true"></span>
      <button type="button" role="tab" id="btnModeChat" aria-selected="true" class="topbar-mode-btn mode-chat is-chat active" data-mode-switch="chat">
        <span class="topbar-mode-ic">C</span>
        <span>Chat</span>
        <span class="topbar-mode-live-badge" id="topbarChatLiveBadge" style="display:none;">3</span>
      </button>
      <button type="button" role="tab" id="btnModeWork" aria-selected="false" class="topbar-mode-btn mode-work is-work" data-mode-switch="work">
        <span class="topbar-mode-ic">P</span>
        <span>Panel</span>
      </button>
    </div>

    <button class="theme-toggle-btn" id="btnTopbarTheme" type="button">
      <span class="theme-toggle-icon" id="topbarThemeIcon">☀</span>
      <span class="theme-toggle-label">浅色</span>
    </button>
  </div>

  <div class="row">
    <div class="ios-seg" id="testIosSeg" role="tablist" aria-label="测试分段">
      <button type="button" class="ios-seg-btn active" data-tab="a">全部</button>
      <button type="button" class="ios-seg-btn" data-tab="b">运行中 (12)</button>
      <button type="button" class="ios-seg-btn" data-tab="c">已停止</button>
    </div>
  </div>

  <div class="row" id="mgSubtabsHost">
    <div class="mg-subtabs" id="testMgSubtabs" role="tablist" aria-label="模型网关模块">
      <button type="button" class="mg-subtab active" data-subtab="providers">服务商管理</button>
      <button type="button" class="mg-subtab" data-subtab="matrix">5 槽位路由矩阵</button>
    </div>
  </div>

  <div class="row">
    <div class="mg-edit-tabs" id="testMgEditTabs" role="tablist" aria-label="Provider 配置分页">
      <button type="button" class="mg-edit-tab active" data-edit-tab="basic">基础连接</button>
      <button type="button" class="mg-edit-tab" data-edit-tab="models">模型与计费</button>
    </div>
  </div>

  <div class="row" id="wrappedSegHost">
    <div class="ios-segmented" id="testWrappedSeg" role="tablist" aria-label="窄容器换行测试">
      <button type="button" class="ios-seg-btn active">超长标签一</button>
      <button type="button" class="ios-seg-btn">超长标签二</button>
      <button type="button" class="ios-seg-btn">超长标签三</button>
    </div>
  </div>

  <script type="module">
    import {
      initMotionSystem,
      attachSlidingIndicator,
      syncSlidingIndicator,
    } from '/js/motion.js';

    function syncTopbarModeSlider({ animate = true } = {}) {
      const sw = document.getElementById('topbarModeSwitch');
      const slider = document.getElementById('topbarModeSlider');
      const activeBtn = sw?.querySelector('.topbar-mode-btn.active');
      if (!sw || !slider || !activeBtn) return false;
      const isChat = activeBtn.classList.contains('is-chat');
      slider.classList.toggle('is-chat', isChat);
      slider.classList.toggle('is-work', !isChat);
      if (!animate) slider.classList.add('no-anim');
      else slider.classList.remove('no-anim');
      slider.style.transform = 'translate3d(' + activeBtn.offsetLeft + 'px, 0, 0)';
      slider.style.width = activeBtn.offsetWidth + 'px';
      slider.classList.add('is-ready');
      if (!animate) {
        void slider.offsetWidth;
        requestAnimationFrame(() => slider.classList.remove('no-anim'));
      }
      return true;
    }

    document.querySelectorAll('#topbarModeSwitch [data-mode-switch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#topbarModeSwitch [data-mode-switch]').forEach((b) => {
          const on = b === btn;
          b.classList.toggle('active', on);
          b.setAttribute('aria-selected', String(on));
        });
        syncTopbarModeSlider({ animate: true });
      });
    });

    document.querySelectorAll('#testIosSeg .ios-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#testIosSeg .ios-seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    document.querySelectorAll('#testMgSubtabs .mg-subtab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#testMgSubtabs .mg-subtab').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    document.querySelectorAll('#testMgEditTabs .mg-edit-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#testMgEditTabs .mg-edit-tab').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    const ro = new ResizeObserver(() => syncTopbarModeSlider({ animate: true }));
    ro.observe(document.getElementById('topbarModeSwitch'));
    document.querySelectorAll('#topbarModeSwitch .topbar-mode-btn').forEach((b) => ro.observe(b));

    syncTopbarModeSlider({ animate: false });
    initMotionSystem();

    window.__MOTION_TEST = {
      syncTopbarModeSlider,
      attachSlidingIndicator,
      syncSlidingIndicator,
      ready: true,
    };
  </script>
</body>
</html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    const rel = urlPath.replace(/^\/+/, '');
    const full = path.resolve(ROOT, 'public', rel);
    if (!full.startsWith(path.resolve(ROOT, 'public')) || !fs.existsSync(full)) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(full);
    const mime =
      ext === '.js' || ext === '.mjs'
        ? 'application/javascript; charset=utf-8'
        : ext === '.css'
          ? 'text/css; charset=utf-8'
          : 'text/plain; charset=utf-8';
    res.writeHead(200, { 'Content-Type': mime });
    res.end(fs.readFileSync(full));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function runInHeadlessBrowser(url, fnSource) {
  const bin = findHeadlessBrowserBinary();
  assert.ok(bin, 'Expected Chrome or Edge binary for real browser verification');

  const debugPort = 9322 + Math.floor(Math.random() * 500);
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-cdp-'));
  const proc = spawn(
    bin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${tmpProfile}`,
      url,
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
        // retry until browser boots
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

    const waitDeadline = Date.now() + 10000;
    while (Date.now() < waitDeadline) {
      const check = await sendCdp('Runtime.evaluate', {
        expression: 'Boolean(window.__MOTION_TEST && window.__MOTION_TEST.ready)',
        returnByValue: true,
      });
      if (check?.result?.value === true) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const evalRes = await sendCdp('Runtime.evaluate', {
      expression: `(${fnSource})()`,
      awaitPromise: true,
      returnByValue: true,
    });

    ws.close();

    if (evalRes.exceptionDetails) {
      throw new Error(
        `Browser exception: ${evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text}`
      );
    }
    return evalRes.result?.value;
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
      // ignore Windows temp lock
    }
  }
}

test('Real Headless Browser CDP: Topbar Chat|Panel sliding pill, dynamic badge resize, global segmented sliders, wrapped-bar safety & theme spin', async () => {
  const { server, baseUrl } = await createMotionHarnessServer();
  try {
    const report = await runInHeadlessBrowser(`${baseUrl}/motion-harness.html`, async () => {
      const waitFrames = (n = 3) =>
        new Promise((resolve) => {
          let left = n;
          const step = () => {
            if (--left <= 0) resolve();
            else requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        });

      await waitFrames(5);

      const slider = document.getElementById('topbarModeSlider');
      const btnChat = document.getElementById('btnModeChat');
      const btnWork = document.getElementById('btnModeWork');
      const liveBadge = document.getElementById('topbarChatLiveBadge');

      const parseDurationSec = (str) => {
        const first = String(str || '').split(',')[0].trim();
        if (first.endsWith('ms')) return parseFloat(first) / 1000;
        if (first.endsWith('s')) return parseFloat(first);
        return 0;
      };

      const initialState = {
        isChat: slider.classList.contains('is-chat'),
        isWork: slider.classList.contains('is-work'),
        noAnimCleared: !slider.classList.contains('no-anim'),
        transform: slider.style.transform,
        width: slider.style.width,
        expectedTransform: `translate3d(${btnChat.offsetLeft}px, 0px, 0px)`,
        expectedWidth: `${btnChat.offsetWidth}px`,
        transitionDurationSec: parseDurationSec(getComputedStyle(slider).transitionDuration),
        beforeOpacity: parseFloat(getComputedStyle(slider, '::before').opacity),
        afterOpacity: parseFloat(getComputedStyle(slider, '::after').opacity),
        activeBtnBg: getComputedStyle(btnChat).backgroundColor,
      };

      // Click Panel
      btnWork.click();
      await waitFrames(3);

      const afterWorkClick = {
        isChat: slider.classList.contains('is-chat'),
        isWork: slider.classList.contains('is-work'),
        transform: slider.style.transform,
        width: slider.style.width,
        expectedTransform: `translate3d(${btnWork.offsetLeft}px, 0px, 0px)`,
        expectedWidth: `${btnWork.offsetWidth}px`,
        transitionDurationSec: parseDurationSec(getComputedStyle(slider).transitionDuration),
      };

      // Show dynamic live badge on Chat and switch back to Chat
      liveBadge.style.display = 'inline-flex';
      btnChat.click();
      await waitFrames(4);

      const afterBadgeChatClick = {
        isChat: slider.classList.contains('is-chat'),
        chatWidthWithBadge: btnChat.offsetWidth,
        sliderWidth: slider.style.width,
        expectedWidth: `${btnChat.offsetWidth}px`,
        sliderTransform: slider.style.transform,
        expectedTransform: `translate3d(${btnChat.offsetLeft}px, 0px, 0px)`,
      };

      // Test .ios-seg sliding pill
      const iosSeg = document.getElementById('testIosSeg');
      const iosSlider = iosSeg.querySelector('.hn-seg-slider');
      const iosBtns = Array.from(iosSeg.querySelectorAll('.ios-seg-btn'));
      iosBtns[1].click();
      await waitFrames(4);

      const iosSegState = {
        hasSlider: Boolean(iosSlider) && iosSeg.classList.contains('hn-has-slider'),
        transitionDurationSec: iosSlider ? parseDurationSec(getComputedStyle(iosSlider).transitionDuration) : 0,
        transform: iosSlider?.style.transform || '',
        width: iosSlider?.style.width || '',
        expectedTransform: `translate3d(${iosBtns[1].offsetLeft}px, ${iosBtns[1].offsetTop}px, 0px)`,
        expectedWidth: `${iosBtns[1].offsetWidth}px`,
      };

      // Test .mg-subtabs sliding pill
      const mgTabs = document.getElementById('testMgSubtabs');
      const mgSlider = mgTabs.querySelector('.hn-seg-slider');
      const mgBtns = Array.from(mgTabs.querySelectorAll('.mg-subtab'));
      mgBtns[1].click();
      await waitFrames(4);

      const mgSubtabsState = {
        hasSlider: Boolean(mgSlider) && mgTabs.classList.contains('hn-has-slider'),
        transitionDurationSec: mgSlider ? parseDurationSec(getComputedStyle(mgSlider).transitionDuration) : 0,
        transform: mgSlider?.style.transform || '',
        width: mgSlider?.style.width || '',
        expectedTransform: `translate3d(${mgBtns[1].offsetLeft}px, ${mgBtns[1].offsetTop}px, 0px)`,
        expectedWidth: `${mgBtns[1].offsetWidth}px`,
      };

      // Test .mg-edit-tabs underline variant
      const mgEdit = document.getElementById('testMgEditTabs');
      const mgEditSlider = mgEdit.querySelector('.hn-seg-slider');
      const mgEditBtns = Array.from(mgEdit.querySelectorAll('.mg-edit-tab'));
      mgEditBtns[1].click();
      await waitFrames(4);

      const mgEditState = {
        isUnderline: Boolean(mgEditSlider && mgEditSlider.classList.contains('is-underline')),
        transform: mgEditSlider?.style.transform || '',
        width: mgEditSlider?.style.width || '',
        expectedTransform: `translate3d(${mgEditBtns[1].offsetLeft}px, 0px, 0px)`,
        expectedWidth: `${mgEditBtns[1].offsetWidth}px`,
      };

      // Test wrapped multi-line safety guard
      const wrappedSeg = document.getElementById('testWrappedSeg');
      const wrappedState = {
        hasSliderActiveClass: wrappedSeg.classList.contains('hn-has-slider'),
        sliderReady: Boolean(wrappedSeg.querySelector('.hn-seg-slider.is-ready')),
      };

      // Test theme toggle spin feedback
      const themeBtn = document.getElementById('btnTopbarTheme');
      themeBtn.click();
      const themeSpinTriggered = themeBtn.classList.contains('is-theme-switching');

      return {
        initialState,
        afterWorkClick,
        afterBadgeChatClick,
        iosSegState,
        mgSubtabsState,
        mgEditState,
        wrappedState,
        themeSpinTriggered,
      };
    });

    // Assertions for Topbar Chat | Panel sliding pill
    assert.equal(report.initialState.isChat, true);
    assert.equal(report.initialState.isWork, false);
    assert.equal(report.initialState.noAnimCleared, true);
    assert.equal(report.initialState.transform, report.initialState.expectedTransform);
    assert.equal(report.initialState.width, report.initialState.expectedWidth);
    assert.ok(report.initialState.transitionDurationSec > 0, 'Topbar slider must have non-zero CSS transitionDuration');
    assert.equal(report.initialState.beforeOpacity, 1);
    assert.equal(report.initialState.afterOpacity, 0);

    assert.equal(report.afterWorkClick.isChat, false);
    assert.equal(report.afterWorkClick.isWork, true);
    assert.equal(report.afterWorkClick.transform, report.afterWorkClick.expectedTransform);
    assert.equal(report.afterWorkClick.width, report.afterWorkClick.expectedWidth);
    assert.ok(report.afterWorkClick.transitionDurationSec > 0);

    assert.equal(report.afterBadgeChatClick.isChat, true);
    assert.equal(report.afterBadgeChatClick.sliderWidth, report.afterBadgeChatClick.expectedWidth);
    assert.equal(report.afterBadgeChatClick.sliderTransform, report.afterBadgeChatClick.expectedTransform);

    // Assertions for .ios-seg & .mg-subtabs & .mg-edit-tabs
    assert.equal(report.iosSegState.hasSlider, true);
    assert.ok(report.iosSegState.transitionDurationSec > 0, '.ios-seg slider must have non-zero CSS transitionDuration');
    assert.equal(report.iosSegState.transform, report.iosSegState.expectedTransform);
    assert.equal(report.iosSegState.width, report.iosSegState.expectedWidth);

    assert.equal(report.mgSubtabsState.hasSlider, true);
    assert.ok(report.mgSubtabsState.transitionDurationSec > 0, '.mg-subtabs slider must have non-zero CSS transitionDuration');
    assert.equal(report.mgSubtabsState.transform, report.mgSubtabsState.expectedTransform);
    assert.equal(report.mgSubtabsState.width, report.mgSubtabsState.expectedWidth);

    assert.equal(report.mgEditState.isUnderline, true);
    assert.equal(report.mgEditState.transform, report.mgEditState.expectedTransform);
    assert.equal(report.mgEditState.width, report.mgEditState.expectedWidth);

    // Wrapped multi-line container must NOT activate misaligned slider
    assert.equal(report.wrappedState.hasSliderActiveClass, false);
    assert.equal(report.wrappedState.sliderReady, false);

    // Theme spin pop triggered
    assert.equal(report.themeSpinTriggered, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
