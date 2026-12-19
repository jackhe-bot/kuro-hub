import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import { createApp } from '../server/index.mjs';
import { DEFAULT_ROOM_ID, extractAndIngestLocalMediaFromReply, resolveRouting } from '../server/routes/agent-chat.mjs';
import { renderMermaidToSvg, renderMermaidCardHtml } from '../public/js/components/mermaid-lite.js';
import {
  renderSplitWorkbenchRightPaneHtml,
  renderSubagentContextDrawerHtml,
} from '../public/js/views/chief-mission-deck.js';
import { parseStructuredReplyDigest } from '../public/js/views/agent-digest.js';

function makeTinyPngBuffer() {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
}

function sendHttp(port, { method = 'GET', path: urlPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Connection: 'close', ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
      if (!reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = String(Buffer.byteLength(payload));
    }
    const req = http.request(
      { hostname: '127.0.0.1', port, path: urlPath, method, headers: reqHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function loginAdmin(port) {
  const res = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username: 'admin', password: 'TestPassword123!' },
  });
  assert.equal(res.status, 200);
  const cookies = Array.isArray(res.headers['set-cookie'])
    ? res.headers['set-cookie']
    : [res.headers['set-cookie']].filter(Boolean);
  const sess = cookies.find((c) => c.startsWith('homenet_session='));
  assert.ok(sess, 'expected homenet_session cookie');
  return sess.split(';')[0];
}

test('extractAndIngestLocalMediaFromReply: ingests workspace HTML/SVG via bare filename, bare path & traces, blocks spoofed SVG', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-rich-media-'));
  const dataDir = path.join(tmpDir, 'data');
  const hostRoot = path.join(tmpDir, 'host-ws');
  const archifyDir = path.join(hostRoot, 'archify');
  const secretFile = path.join(tmpDir, 'secret.html');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(archifyDir, { recursive: true });

  const workflowHtmlPath = path.join(archifyDir, 'skill-upgrade-workflow.html');
  const workflowHtml =
    '<!DOCTYPE html><html><head><title>Skill 定期检查与升级流程</title></head><body><h1>Flow</h1><script>window.__ok=1;</script></body></html>';
  fs.writeFileSync(workflowHtmlPath, workflowHtml, 'utf8');

  const validSvgPath = path.join(archifyDir, 'topology.svg');
  const validSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40"><rect width="100" height="40" fill="#2563eb"/></svg>';
  fs.writeFileSync(validSvgPath, validSvg, 'utf8');

  const fakeSvgPath = path.join(archifyDir, 'fake.svg');
  fs.writeFileSync(fakeSvgPath, '<html><script>alert(1)</script></html>', 'utf8');

  const chartPngPath = path.join(archifyDir, 'latency-chart.png');
  fs.writeFileSync(chartPngPath, makeTinyPngBuffer());

  fs.writeFileSync(secretFile, '<html><body>SECRET</body></html>', 'utf8');

  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dataDir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
  });
  await app.start();

  const prevMap = process.env.AGENT_HOST_MEDIA_MAP;
  process.env.AGENT_HOST_MEDIA_MAP = `/var/lib/dsh-agy/workspace=${hostRoot}`;

  try {
    const port = app.server.address().port;
    const cookie = await loginAdmin(port);
    const authHeaders = { Cookie: cookie };

    const reply = [
      '图已画好，是一个单文件 HTML，可以切换明暗主题：',
      '`skill-upgrade-workflow.html`',
      '',
      '另外生成了矢量拓扑图 /var/lib/dsh-agy/workspace/archify/topology.svg 以及延迟图 latency-chart.png。',
      '非法尝试：`fake.svg` 和 /var/lib/dsh-agy/workspace/../secret.html 。',
    ].join('\n');

    const traces = [
      {
        type: 'tool',
        tool: 'write_file',
        title: 'Write /var/lib/dsh-agy/workspace/archify/latency-chart.png',
        output: 'saved /var/lib/dsh-agy/workspace/archify/latency-chart.png (67 bytes)',
      },
    ];

    const res = await extractAndIngestLocalMediaFromReply(app.db, {
      roomId: DEFAULT_ROOM_ID,
      messageId: 'msg_rich_1',
      roleId: 'developer',
      roleName: '开发员',
      roomName: '研发测试群',
      content: reply,
      traces,
    });

    assert.equal(res.htmlArtifacts.length, 1, 'should ingest skill-upgrade-workflow.html into htmlArtifacts');
    assert.equal(res.htmlArtifacts[0].filename, 'skill-upgrade-workflow.html');
    assert.equal(res.htmlArtifacts[0].title, 'Skill 定期检查与升级流程');
    assert.match(res.htmlArtifacts[0].previewUrl, /^\/api\/agent-chat\/artifacts\/[^/]+\/content$/);

    // SVG + PNG ingested; spoofed fake.svg & traversal secret.html rejected
    assert.equal(res.mediaAttachments.length, 2, 'should ingest valid SVG and trace-matched PNG only');
    const cats = res.mediaAttachments.map((a) => `${a.filename}:${a.mimeType}`).sort();
    assert.deepEqual(cats, ['latency-chart.png:image/png', 'topology.svg:image/svg+xml']);

    // Verify HTTP serving headers for HTML & SVG artifacts
    const htmlRes = await sendHttp(port, { path: res.htmlArtifacts[0].previewUrl, headers: authHeaders });
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(htmlRes.headers['x-frame-options'], 'SAMEORIGIN');
    assert.equal(
      htmlRes.headers['content-security-policy'],
      'sandbox allow-scripts allow-forms allow-modals allow-popups'
    );
    assert.equal(htmlRes.text, workflowHtml);

    const svgAtt = res.mediaAttachments.find((a) => a.filename === 'topology.svg');
    const svgRes = await sendHttp(port, { path: svgAtt.previewUrl, headers: authHeaders });
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers['content-type'], 'image/svg+xml');
    assert.equal(
      svgRes.headers['content-security-policy'],
      "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    );
    assert.equal(svgRes.text, validSvg);
  } finally {
    if (prevMap === undefined) delete process.env.AGENT_HOST_MEDIA_MAP;
    else process.env.AGENT_HOST_MEDIA_MAP = prevMap;
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('mermaid-lite renders flowchart TD, sequenceDiagram, stateDiagram-v2 safely without XSS', () => {
  const flowSrc = `flowchart TD
    A[Cron 定时触发<br/>每 6 小时] --> B[扫描已安装 Skill]
    B --> C{有上游更新?}
    C -->|否| D[记录日志并结束]
    C -->|是| E["拉取变更 & <script>alert(1)</script>"]
    E --> F([通知群管家审批])`;

  const flowSvg = renderMermaidToSvg(flowSrc);
  assert.match(flowSvg, /^<svg[\s>]/);
  assert.ok(flowSvg.includes('Cron 定时触发'));
  assert.ok(flowSvg.includes('有上游更新?'));
  assert.ok(!flowSvg.includes('<script>'), 'raw script tag must be HTML-escaped');

  const cardHtml = renderMermaidCardHtml(flowSrc);
  assert.ok(cardHtml.includes('data-mermaid-card="'));
  assert.ok(cardHtml.includes('Mermaid · 流程图'));
  assert.ok(cardHtml.includes('data-mode="source"'));

  const seqSvg = renderMermaidToSvg(`sequenceDiagram
    participant U as 杰
    participant K as 小黑管家
    U->>K: 画流程图
    K-->>U: 返回 HTML 预览`);
  assert.match(seqSvg, /^<svg[\s>]/);
  assert.ok(seqSvg.includes('小黑管家'));
  assert.ok(seqSvg.includes('返回 HTML 预览'));

  const stateSvg = renderMermaidToSvg(`stateDiagram-v2
    [*] --> Idle
    Idle --> Running : 派单
    Running --> Done : 验收通过
    Done --> [*]`);
  assert.match(stateSvg, /^<svg[\s>]/);
  assert.ok(stateSvg.includes('Running'));
  assert.ok(stateSvg.includes('验收通过'));
});

test('chief-mission-deck renders htmlPreview and media attachments in right-side role stream & drawer', () => {
  const msg = {
    id: 'msg_media_1',
    senderType: 'agent',
    roleId: 'developer',
    senderName: '开发员',
    status: 'completed',
    content: '',
    createdAt: '2026-12-19T15:30:00.000Z',
    meta: {
      htmlArtifacts: [
        {
          id: 'art_html_1',
          title: 'Skill 升级流程图',
          filename: 'skill-upgrade-workflow.html',
          previewUrl: '/api/agent-chat/artifacts/art_html_1/content',
        },
      ],
      artifacts: [
        {
          id: 'art_img_1',
          category: 'image',
          title: 'topology.svg',
          filename: 'topology.svg',
          mimeType: 'image/svg+xml',
          previewUrl: '/api/agent-chat/artifacts/art_img_1/content',
        },
      ],
    },
  };

  const node = {
    key: 'live:msg_media_1',
    kind: 'step',
    roleId: 'developer',
    roleName: '开发员',
    title: '绘制流程图',
    status: 'done',
    msgId: 'msg_media_1',
    msg,
    msgs: [msg],
  };

  const mission = {
    batchId: 'live_batch_1',
    isChannelLiveCollab: true,
    isCompleted: true,
    nodes: [node],
    nodesByKey: { 'live:msg_media_1': node },
    allNodesByKey: new Map([['live:msg_media_1', node]]),
    allMsgsById: new Map([['msg_media_1', msg]]),
  };

  const splitHtml = renderSplitWorkbenchRightPaneHtml(mission, {
    selectedNodeKey: 'live:msg_media_1',
    selectedRoleId: 'developer',
    messages: [msg],
    renderHtmlPreviewForMsg: () => '<div class="ac-html-preview-card" data-test-html="1">HTML_CARD</div>',
    renderAttachmentsForMsg: () => '<div class="ac-msg-attachments" data-test-att="1">IMG_GRID</div>',
  });

  assert.ok(splitHtml.includes('data-test-html="1"'), 'split role stream must render HTML preview card');
  assert.ok(splitHtml.includes('data-test-att="1"'), 'split role stream must render media attachments');
  assert.ok(!splitHtml.includes('本轮暂无正文输出'), 'media-only turn must not show empty-turn fallback');

  const drawerHtml = renderSubagentContextDrawerHtml(mission, {
    selectedNodeKey: 'live:msg_media_1',
    activeTab: 'output',
    messages: [msg],
    renderHtmlPreviewForMsg: () => '<div class="ac-html-preview-card" data-test-html="1">HTML_CARD</div>',
    renderAttachmentsForMsg: () => '<div class="ac-msg-attachments" data-test-att="1">IMG_GRID</div>',
  });

  assert.ok(drawerHtml.includes('data-test-html="1"'), 'mission drawer output tab must render HTML preview card');
  assert.ok(drawerHtml.includes('data-test-att="1"'), 'mission drawer output tab must render media attachments');
});

test('resolveRouting ignores appended [Skill ...] prompt boilerplate so /archify never triggers team_egm', () => {
  const roles = [
    { id: 'chief', name: '群管家', title: '总控', enabled: true },
    { id: 'developer', name: '开发员', title: '代码开发', enabled: true },
    { id: 'operator', name: '运维员', title: '运维监控', enabled: true },
    { id: 'researcher', name: '调研员', title: '技术调研', enabled: true },
  ];
  const room = {
    id: 'room_archify_test',
    kind: 'channel',
    defaultRoleId: 'researcher',
    memberRoles: ['chief', 'developer', 'operator', 'researcher'],
    teamMode: false,
    autoEgmReview: false,
  };
  const contentWithArchifySkill = `/archify 绘制svg 流程图啊\n\n[Skill /archify（Archify 架构与流程图绘制）：绘制架构图、流程图时严格遵循 Archify 标准：\n1. 类型路由：系统组件/拓扑用 architecture，审批/运行流程用 workflow，接口调用链用 sequence。\n2. 证据优先：若图表反映真实代码或基础设施，先核对真实文件/端口/依赖，做架构诊断。]`;

  const route = resolveRouting({
    room,
    content: contentWithArchifySkill,
    roles,
    messages: [],
  });
  assert.notEqual(route.routeMode, 'team_egm', 'appended skill prompt keywords must not trigger opaque team_egm');
  assert.equal(route.useTeam, false);
});

test('agent-digest does not duplicate parent bullet text when sub-bullets exist and cleans file:// links', () => {
  const md = [
    '分支还没推上去，draft PR 也没开。',
    '',
    '### 结果',
    '- 本地分支没变。`feat/samesource-hardening-v2` 有 4 个提交。',
    '  - 基于 `8c41bad`，落后 `origin/main` 3 个提交。',
    '',
    '### 需要你确认',
    '- 如果要我来开 PR，令牌需要有写权限：',
    '  - fine-grained 令牌：`jackhe-bot/kuro-hub`',
    '  - classic 令牌：`repo`',
    '- 描述已写好，在 [pr-samesource-hardening.md](file:///var/lib/dsh-agy/.gemini/antigravity-cli/brain/c2207be3-fedc-4102-bec9-64d8b56d0de1/pr-samesource-hardening.md)。',
  ].join('\n');

  const digest = parseStructuredReplyDigest(md);
  assert.ok(digest && Array.isArray(digest.sections));
  const allItems = digest.sections.flatMap((s) => s.items || []);
  for (const it of allItems) {
    if (it.title && it.detail) {
      assert.equal(
        it.detail.startsWith(it.title),
        false,
        `digest detail must not repeat title: title="${it.title}" detail="${it.detail}"`
      );
    }
    assert.equal(String(it.detail || '').includes('file:///'), false, 'file:// raw URI must not leak in digest');
  }
});

test('stripSkillPromptNotes hides expanded [Skill ...] prompt and renders /cmd tag with Chinese title', async () => {
  if (typeof globalThis.window === 'undefined') {
    globalThis.window = { location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
  }
  if (typeof globalThis.localStorage === 'undefined') {
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  }
  const { stripSkillPromptNotes, renderInlineMarkdown } = await import('../public/js/views/agent-chat.js');
  const raw = `/archify 绘制svg 流程图啊\n\n[Skill /archify（Archify 架构与流程图绘制）：绘制架构图、流程图时严格遵循 Archify 标准：\n1. 类型路由：architecture / workflow\n2. 交付形态：单文件 HTML（含 [内联 SVG]）。]`;
  const stripped = stripSkillPromptNotes(raw);
  assert.equal(stripped.text, '/archify 绘制svg 流程图啊');
  assert.equal(stripped.skillTitles.get('/archify'), 'Archify 架构与流程图绘制');

  const inlineHtml = renderInlineMarkdown(stripped.text, { skillTitles: stripped.skillTitles });
  assert.ok(inlineHtml.includes('class="ac-inline-label is-skill has-title"'));
  assert.ok(inlineHtml.includes('/archify'));
  assert.ok(inlineHtml.includes('Archify 架构与流程图绘制'));
  assert.ok(!inlineHtml.includes('类型路由'), 'skill prompt body must not leak into rendered user bubble');
});

