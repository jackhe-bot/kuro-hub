import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GEN_UI_SYSTEM_PROMPT,
  extractGenUiFromText,
  sanitizeGenUiBlocks,
} from '../server/lib/gen-ui.mjs';
import {
  bindGenUiInteractions,
  hasInteractiveGenUiBlocks,
  renderGenUiBlocksHtml,
} from '../public/js/gen-ui.js';
import {
  DEFAULT_ROLE_MCP_POLICY,
  getDefaultRoleMcpPolicy,
} from '../server/lib/role-mcp-policy.mjs';
import {
  detectSensitiveCredentialIntent,
  shouldInjectGenUiPrompt,
} from '../server/routes/agent-chat.mjs';

function createMockElement(tagName, { classes = [], attrs = {}, textContent = '', hidden = false, disabled = false } = {}) {
  const classSet = new Set(classes);
  const attrMap = new Map(Object.entries(attrs));
  const listeners = new Map();
  const el = {
    tagName: tagName.toUpperCase(),
    parentNode: null,
    children: [],
    textContent,
    hidden,
    disabled,
    style: {},
    dataset: {},
    classList: {
      add: (...cs) => cs.forEach((c) => classSet.add(c)),
      remove: (...cs) => cs.forEach((c) => classSet.delete(c)),
      contains: (c) => classSet.has(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classSet.has(c)) classSet.delete(c);
          else classSet.add(c);
        } else if (force) classSet.add(c);
        else classSet.delete(c);
      },
    },
    getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
    setAttribute: (k, v) => attrMap.set(k, String(v)),
    removeAttribute: (k) => attrMap.delete(k),
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    prepend(child) {
      child.parentNode = el;
      el.children.unshift(child);
      return child;
    },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    matches(selector) {
      return selector
        .split(',')
        .map((s) => s.trim())
        .some((sel) => {
          if (sel === '.gui-media-poster-img') return classSet.has('gui-media-poster-img');
          if (sel === '.gui-media-poster') return classSet.has('gui-media-poster');
          if (sel === '.gui-media-poster-fallback') return classSet.has('gui-media-poster-fallback');
          if (sel === '.gui-block') return classSet.has('gui-block');
          if (sel === '[data-genui-action]') return attrMap.has('data-genui-action');
          if (sel === 'button[data-genui-action="prompt"]') {
            return el.tagName === 'BUTTON' && attrMap.get('data-genui-action') === 'prompt';
          }
          if (sel === 'button[data-genui-action="fill"]') {
            return el.tagName === 'BUTTON' && attrMap.get('data-genui-action') === 'fill';
          }
          if (sel === '[data-genui-acted-badge]') return attrMap.has('data-genui-acted-badge');
          if (sel === '.gui-head-right') return classSet.has('gui-head-right');
          if (sel === ':scope > .gui-head') return classSet.has('gui-head');
          return false;
        });
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (ch.matches(selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return out;
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] || null;
    },
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'capture' : 'bubble'}`;
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key).add(fn);
    },
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'capture' : 'bubble'}`;
      listeners.get(key)?.delete(fn);
    },
    listenerCount(type, capture = false) {
      const key = `${type}:${capture ? 'capture' : 'bubble'}`;
      return listeners.get(key)?.size || 0;
    },
    async dispatch(type, target, capture = false) {
      const key = `${type}:${capture ? 'capture' : 'bubble'}`;
      const fns = Array.from(listeners.get(key) || []);
      for (const fn of fns) {
        await fn({ target });
      }
    },
  };
  return el;
}

test('sanitizeGenUiBlocks: parses media_cards & alias media_gallery with limits and XSS stripping', () => {
  const longVerdict = '超长短评'.repeat(80);
  const blocks = sanitizeGenUiBlocks([
    {
      type: 'media_cards',
      title: '<b>全屋影库检索结果</b><script>alert(1)</script>',
      subtitle: '已聚合 Emby / MoviePilot / OpenList 库存',
      badge: '命中 2 部',
      tone: 'success',
      layout: 'grid',
      items: [
        {
          id: 'dune-2',
          tmdbId: 693134,
          mediaType: 'movie',
          title: '沙丘2',
          originalTitle: 'Dune: Part Two',
          year: 2024,
          posterUrl: '/api/media-hub/poster?src=tmdb&path=%2Fabc.jpg',
          ratings: [
            { source: '豆瓣', score: '8.2', tone: 'ok' },
            { source: 'TMDB', score: '8.3', tone: 'blue' },
            { source: 'IMDb', score: '8.5', tone: 'warn' },
            { source: 'Extra', score: '9.9', tone: 'neutral' },
          ],
          specs: ['4K UHD', 'DoVi', 'HDR10+', 'Atmos', 'REMUX', '中字', '第7个应截断'],
          inventory: [
            { source: 'Emby', label: '4K 原盘已入库', state: 'owned_best' },
            { source: 'MoviePilot', label: '已订阅洗版', state: 'subscribed' },
            { source: 'OpenList', label: '115 网盘秒存', state: 'cloud_ready' },
            { source: 'qB', label: '下载中 42%', state: 'downloading' },
            { source: 'Jellyfin', label: '1080P 可洗版', state: 'owned_upgradeable' },
            { source: 'Extra', label: '第6个应截断', state: 'missing' },
          ],
          verdict: longVerdict,
          actions: [
            { label: '立即洗版 4K', kind: 'prompt', prompt: '请通过 MoviePilot 为沙丘2订阅 4K REMUX 洗版', tone: 'blue' },
            { label: '调整参数', kind: 'fill', prompt: '关于沙丘2的清晰度偏好：' },
            { label: '复制 TMDB ID', kind: 'copy', value: '693134' },
            { label: '第4个应截断', kind: 'prompt', prompt: 'ignored' },
          ],
        },
        {
          // Missing title -> must be dropped
          id: 'invalid-no-title',
          posterUrl: '/i/emby',
        },
        {
          id: 'emby-local',
          mediaType: 'tv',
          title: '三体',
          year: '2023',
          posterUrl: '/i/emby',
          inventory: [{ source: 'Emby', label: '缺失', state: 'invalid_state_falls_back' }],
        },
      ],
    },
    {
      type: 'media_gallery',
      title: '别名 media_gallery 测试',
      layout: 'list',
      items: [
        {
          id: 'g-1',
          mediaType: 'movie',
          title: '星际穿越',
          posterUrl: '/api/plugins/media-hub/poster?id=157336',
        },
      ],
    },
  ]);

  assert.equal(blocks.length, 2);
  const b0 = blocks[0];
  assert.equal(b0.type, 'media_cards');
  assert.equal(b0.title, '全屋影库检索结果');
  assert.equal(b0.tone, 'ok');
  assert.equal(b0.layout, 'grid');
  assert.equal(b0.items.length, 2);

  const c0 = b0.items[0];
  assert.equal(c0.tmdbId, 693134);
  assert.equal(c0.mediaType, 'movie');
  assert.equal(c0.year, 2024);
  assert.equal(c0.posterUrl, '/api/media-hub/poster?src=tmdb&path=%2Fabc.jpg');
  assert.equal(c0.ratings.length, 3);
  assert.equal(c0.specs.length, 6);
  assert.equal(c0.inventory.length, 5);
  assert.equal(c0.verdict.length, 220);
  assert.equal(c0.actions.length, 3);
  assert.deepEqual(
    c0.actions.map((a) => a.kind),
    ['prompt', 'fill', 'copy']
  );

  const c1 = b0.items[1];
  assert.equal(c1.title, '三体');
  assert.equal(c1.posterUrl, '/i/emby');
  assert.equal(c1.inventory[0].state, 'missing');

  const b1 = blocks[1];
  assert.equal(b1.type, 'media_cards');
  assert.equal(b1.layout, 'list');
  assert.equal(b1.items[0].posterUrl, '/api/plugins/media-hub/poster?id=157336');
});

test('sanitizeGenUiBlocks: enforces strict same-origin posterUrl whitelist', () => {
  const cases = [
    { input: 'http://evil.com/poster.jpg', expected: '' },
    { input: 'https://image.tmdb.org/t/p/w500/abc.jpg', expected: '' },
    { input: 'javascript:alert(1)', expected: '' },
    { input: 'data:image/png;base64,iVBORw0KGgo=', expected: '' },
    { input: '//evil.com/poster.jpg', expected: '' },
    { input: '/api/other/poster?id=1', expected: '' },
    { input: '/api/media-hub/poster?../../etc/passwd', expected: '' },
    { input: '/api/media-hub/poster?src=https%3A%2F%2Fimage.tmdb.org%2Fa.jpg', expected: '/api/media-hub/poster?src=https%3A%2F%2Fimage.tmdb.org%2Fa.jpg' },
    { input: '/api/plugins/media-hub/poster?src=emby-1', expected: '/api/plugins/media-hub/poster?src=emby-1' },
    { input: '/i/emby', expected: '/i/emby' },
  ];

  const blocks = sanitizeGenUiBlocks([
    {
      type: 'media_cards',
      items: cases.slice(0, 8).map((c, idx) => ({ id: `c-${idx}`, title: `片${idx}`, posterUrl: c.input })),
    },
    {
      type: 'media_cards',
      items: cases.slice(8).map((c, idx) => ({ id: `c2-${idx}`, title: `片B${idx}`, posterUrl: c.input })),
    },
  ]);

  const allItems = [...blocks[0].items, ...blocks[1].items];
  assert.equal(allItems.length, cases.length);
  cases.forEach((c, idx) => {
    assert.equal(allItems[idx].posterUrl, c.expected, `posterUrl case failed for ${c.input}`);
  });
});

test('GEN_UI_SYSTEM_PROMPT documents media_cards schema and same-origin posterUrl rule', () => {
  assert.ok(GEN_UI_SYSTEM_PROMPT.includes('media_cards'));
  assert.ok(GEN_UI_SYSTEM_PROMPT.includes('media_gallery'));
  assert.ok(GEN_UI_SYSTEM_PROMPT.includes('/api/media-hub/poster?'));

  const extracted = extractGenUiFromText(
    '已为你检索到以下影片：\n```genui\n{"type":"media_gallery","title":"检索结果","items":[{"title":"奥本海默","posterUrl":"/api/media-hub/poster?id=872585"}]}\n```'
  );
  assert.equal(extracted.uiBlocks.length, 1);
  assert.equal(extracted.uiBlocks[0].type, 'media_cards');
  assert.equal(extracted.uiBlocks[0].items[0].posterUrl, '/api/media-hub/poster?id=872585');
});

test('frontend renderer & bindGenUiInteractions: CSP-safe rendering, capture-phase poster fallback & deduped action click', async () => {
  const sampleBlock = {
    type: 'media_cards',
    title: '选片推荐',
    subtitle: '共 2 部高分影片',
    badge: '4K 优先',
    layout: 'grid',
    items: [
      {
        id: 'm1',
        tmdbId: 693134,
        mediaType: 'movie',
        title: '沙丘2',
        originalTitle: 'Dune: Part Two',
        year: 2024,
        posterUrl: '/api/media-hub/poster?src=693134',
        ratings: [
          { source: '豆瓣', score: '8.2', tone: 'ok' },
          { source: 'TMDB', score: '8.3', tone: 'blue' },
        ],
        specs: ['4K UHD', 'DoVi'],
        inventory: [
          { source: 'Emby', label: '已入库 4K', state: 'owned_best' },
          { source: 'qB', label: '下载中', state: 'downloading' },
          { source: 'MP', label: '已订阅', state: 'subscribed' },
          { source: '网盘', label: '云端就绪', state: 'cloud_ready' },
          { source: '备份', label: '可洗版', state: 'owned_upgradeable' },
        ],
        verdict: '视听史诗级续作，建议优先点播 4K DoVi 原盘。',
        actions: [
          { label: '立即订阅洗版', kind: 'prompt', prompt: '订阅沙丘2 4K 洗版', tone: 'blue' },
        ],
      },
      {
        id: 'm2',
        mediaType: 'tv',
        title: '黑镜',
        posterUrl: 'https://evil.example/blocked.jpg',
        inventory: [{ source: 'Emby', label: '未入库', state: 'missing' }],
      },
    ],
  };

  assert.equal(hasInteractiveGenUiBlocks([sampleBlock]), true);
  assert.equal(
    hasInteractiveGenUiBlocks([{ type: 'media_cards', items: [{ title: '无动作影片', actions: [] }] }]),
    false
  );

  const html = renderGenUiBlocksHtml([sampleBlock]);
  assert.ok(html.includes('data-genui-type="media_cards"'));
  assert.ok(html.includes('class="gui-media-grid"'));
  assert.ok(html.includes('class="gui-media-poster-img"'));
  assert.ok(html.includes('src="/api/media-hub/poster?src=693134"'));
  assert.equal(html.includes('evil.example'), false, 'client renderer must also enforce posterUrl whitelist');
  assert.equal(/\bon(?:error|load|click|change)=/i.test(html), false, 'strictly CSP-safe: 0 inline event handlers');
  assert.ok(html.includes('gui-media-inv-badge tone-ok'));
  assert.ok(html.includes('gui-media-inv-badge tone-accent'));
  assert.ok(html.includes('gui-media-inv-badge tone-indigo'));
  assert.ok(html.includes('gui-media-inv-badge tone-warn'));
  assert.ok(html.includes('gui-media-inv-badge tone-teal'));
  assert.ok(html.includes('gui-media-inv-badge tone-neutral'));

  // Verify capture-phase error delegation + WeakSet dedupe + prompt action acted state
  const root = createMockElement('div');
  const blockEl = createMockElement('section', {
    classes: ['gui-block', 'gui-block-media-cards'],
    attrs: { 'data-genui-type': 'media_cards' },
  });
  const posterBox = createMockElement('div', { classes: ['gui-media-poster'] });
  const imgEl = createMockElement('img', { classes: ['gui-media-poster-img'] });
  const fallbackEl = createMockElement('div', {
    classes: ['gui-media-poster-fallback'],
    attrs: { hidden: '' },
    hidden: true,
  });
  posterBox.appendChild(imgEl);
  posterBox.appendChild(fallbackEl);
  const promptBtn = createMockElement('button', {
    classes: ['gui-action-btn'],
    attrs: {
      'data-genui-action': 'prompt',
      'data-genui-label': '立即订阅洗版',
      'data-genui-prompt': '订阅沙丘2 4K 洗版',
    },
  });
  blockEl.appendChild(posterBox);
  blockEl.appendChild(promptBtn);
  root.appendChild(blockEl);

  const sentPrompts = [];
  const cleanup1 = bindGenUiInteractions(root, {
    onSendPrompt: (p) => sentPrompts.push(p),
  });
  // Calling twice on same root must NOT duplicate capture-phase error listener
  bindGenUiInteractions(root, {
    onSendPrompt: (p) => sentPrompts.push(p),
  });
  assert.equal(root.listenerCount('error', true), 1);

  await root.dispatch('error', imgEl, true);
  assert.equal(imgEl.hidden, true);
  assert.equal(imgEl.style.display, 'none');
  assert.equal(fallbackEl.hidden, false);
  assert.equal(fallbackEl.getAttribute('hidden'), null);

  // Clicking prompt button fires once (900ms per-button debounce) WITHOUT locking the entire media_cards wall
  await root.dispatch('click', promptBtn, false);
  await root.dispatch('click', promptBtn, false);
  assert.deepEqual(sentPrompts, ['订阅沙丘2 4K 洗版']);
  assert.equal(blockEl.classList.contains('is-acted'), false);
  assert.equal(promptBtn.disabled, true);

  cleanup1();
  assert.equal(root.listenerCount('error', true), 0);
});

test('role-mcp-policy: chief, researcher, and operator include media-hub by default without altering other roles', () => {
  const defaults = getDefaultRoleMcpPolicy();
  for (const roleId of ['chief', 'researcher', 'operator']) {
    assert.ok(
      DEFAULT_ROLE_MCP_POLICY[roleId].plugins.includes('media-hub'),
      `DEFAULT_ROLE_MCP_POLICY.${roleId}.plugins should include media-hub`
    );
    assert.ok(
      defaults[roleId].plugins.includes('media-hub'),
      `getDefaultRoleMcpPolicy().${roleId}.plugins should include media-hub`
    );
    assert.ok(
      defaults[roleId].externalMcps.includes('media-hub'),
      `getDefaultRoleMcpPolicy().${roleId}.externalMcps should include media-hub`
    );
  }
  for (const roleId of ['guardian', 'reviewer', 'developer', 'office', 'creator']) {
    assert.equal(
      defaults[roleId].plugins.includes('media-hub'),
      false,
      `${roleId} should not enable media-hub by default`
    );
  }
});

test('agent-chat triggers: media queries trigger GenUI and media service credentials trigger Vault guard', () => {
  assert.equal(shouldInjectGenUiPrompt('帮我搜片：沙丘2 4K 蓝光 Emby 库存'), true);
  assert.equal(shouldInjectGenUiPrompt('查看 MoviePilot 追剧订阅状态'), true);
  assert.equal(detectSensitiveCredentialIntent('帮我配置 MoviePilot 的 API Key'), true);
  assert.equal(detectSensitiveCredentialIntent('更新 Emby 鉴权 token'), true);
  assert.equal(detectSensitiveCredentialIntent('填入 Tavily 搜索 key'), true);
});
