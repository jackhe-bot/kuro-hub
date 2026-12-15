import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../server/index.mjs';
import { extractSubagentQuestion, syncSubagentTerminalState } from '../server/routes/agent-chat.mjs';

function sendHttp(port, { method = 'GET', path: reqPath, headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : JSON.stringify(body);
    const h = { ...headers };
    if (payload !== null) {
      h['Content-Type'] = 'application/json';
      h['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, method, path: reqPath, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode || 0, headers: res.headers, json, text });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('extractSubagentQuestion: explicit marker and conservative trailing-question heuristic', () => {
  assert.equal(
    extractSubagentQuestion('排查完毕。\n[[NEEDS_INPUT]]请提供 PVE API Token 的作用域：只读还是读写？[[/NEEDS_INPUT]]'),
    '请提供 PVE API Token 的作用域：只读还是读写？'
  );
  assert.equal(
    extractSubagentQuestion('已定位两种修复路径。\n\n请确认是否继续执行方案 B（会重启 nginx）？'),
    '请确认是否继续执行方案 B（会重启 nginx）？'
  );
  assert.equal(extractSubagentQuestion('Done. Should I apply the patch to production?'), 'Done. Should I apply the patch to production?');
  // Plain completions / rhetorical questions in the middle are NOT treated as asks
  assert.equal(extractSubagentQuestion('结论：缓存 Map 未设上限。已给出 LRU 补丁。'), '');
  assert.equal(extractSubagentQuestion('为什么会 502？因为上游超时。已修复。'), '');
  assert.equal(extractSubagentQuestion('今天天气怎么样？'), '', 'question without request cue is ignored');
  assert.equal(extractSubagentQuestion(''), '');
  assert.ok(extractSubagentQuestion(`[[NEEDS_INPUT]]${'很长'.repeat(400)}[[/NEEDS_INPUT]]`).length <= 300);
});

test('HTTP: subagent ending with a question enters needs_input, surfaces question to parent, reply resumes it', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-subask-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dataDir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'StrongPassword!2026',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
  });
  t.after(async () => {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const { port } = await app.start();
  const login = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username: 'admin', password: 'StrongPassword!2026' },
  });
  const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const auth = { Cookie: cookie, 'X-CSRF-Token': login.json?.csrfToken || '' };
  const dm = await sendHttp(port, { method: 'POST', path: '/api/agent-chat/dm', headers: auth, body: { roleId: 'developer' } });
  const dmId = dm.json.room.id;
  const listPath = `/api/agent-chat/rooms/${encodeURIComponent(dmId)}/subagents?includeArchived=1`;

  const created = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmId)}/subagents`,
    headers: auth,
    body: { roleId: 'researcher', prompt: '调研证书续签策略' },
  });
  assert.equal(created.status, 201);
  const subId = created.json.subagent.id;

  // wait for demo run to settle so we can deterministically drive terminal state
  const deadline = Date.now() + 6000;
  let sub = null;
  while (Date.now() < deadline) {
    const l = await sendHttp(port, { path: listPath, headers: auth });
    sub = l.json.subagents.find((s) => s.id === subId);
    if (sub && sub.subagentState !== 'running') break;
    await new Promise((r) => setTimeout(r, 40));
  }

  const updated = syncSubagentTerminalState(app.db, {
    roomId: subId,
    status: 'completed',
    content: '找到两个续签窗口。\n[[NEEDS_INPUT]]请确认续签阈值用 15 天还是 30 天？[[/NEEDS_INPUT]]',
  });
  assert.equal(updated.subagentState, 'needs_input');
  assert.equal(updated.subagentQuestion, '请确认续签阈值用 15 天还是 30 天？');

  const l2 = await sendHttp(port, { path: listPath, headers: auth });
  const asked = l2.json.subagents.find((s) => s.id === subId);
  assert.equal(asked.subagentState, 'needs_input');
  assert.equal(asked.subagentQuestion, '请确认续签阈值用 15 天还是 30 天？');

  // Auto-reuse must NOT hijack a subagent that is waiting on the user
  const other = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmId)}/subagents`,
    headers: auth,
    body: { roleId: 'researcher', prompt: '另一个不相关任务' },
  });
  assert.equal(other.status, 201);
  assert.notEqual(other.json.subagent.id, subId);

  // Inline reply from the parent composer = explicit reuse with the answer as prompt
  const reply = await sendHttp(port, {
    method: 'POST',
    path: `/api/agent-chat/rooms/${encodeURIComponent(dmId)}/subagents`,
    headers: auth,
    body: { reuseSubagentId: subId, prompt: '用 30 天' },
  });
  assert.equal(reply.status, 201);
  assert.equal(reply.json.reused, true);
  const l3 = await sendHttp(port, { path: listPath, headers: auth });
  const resumed = l3.json.subagents.find((s) => s.id === subId);
  assert.equal(resumed.subagentQuestion, '', 'question cleared once answered');

  // A plain completion clears needs_input back to standby
  const done = syncSubagentTerminalState(app.db, { roomId: subId, status: 'completed', content: '已按 30 天配置完成。' });
  assert.equal(done.subagentState, 'standby');
  assert.equal(done.subagentQuestion, '');
});

test('frontend: parent composer renders inline ask cards for needs_input subagents', () => {
  const src = fs.readFileSync(path.resolve('public/js/views/agent-chat.js'), 'utf8');
  assert.ok(src.includes('function renderSubagentAskCardsHtml('));
  assert.ok(src.includes('id="acSubagentAskSlot"'));
  assert.ok(src.includes("s.subagentState === 'needs_input'"));
  assert.ok(src.includes('data-sub-ask-send'));
  assert.ok(src.includes('reuseSubagentId: subId'), 'reply goes through explicit reuse API');
  assert.match(src, /\['running', 'standby', 'needs_input', 'failed', 'cancelled', 'readonly'\]/);
});

test('renderMarkdownLite hides the raw NEEDS_INPUT marker', async () => {
  const hadWindow = 'window' in globalThis;
  if (!hadWindow) {
    globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { hash: '' }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  }
  try {
    const { renderMarkdownLite } = await import('../public/js/views/agent-chat.js');
    const html = renderMarkdownLite('完成一半。\n[[NEEDS_INPUT]]用 15 天还是 30 天？[[/NEEDS_INPUT]]');
    assert.ok(!html.includes('[[NEEDS_INPUT'));
    assert.ok(html.includes('等待你的回复'));
  } finally {
    if (!hadWindow) delete globalThis.window;
  }
});
