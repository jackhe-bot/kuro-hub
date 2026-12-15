import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../server/index.mjs';
import { normalizeAllowedSubagentRoles, isSubagentRoleAllowed } from '../server/routes/agent-chat.mjs';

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

test('normalizeAllowedSubagentRoles / isSubagentRoleAllowed semantics', () => {
  assert.equal(normalizeAllowedSubagentRoles(null), null);
  assert.equal(normalizeAllowedSubagentRoles(undefined), null);
  assert.deepEqual(normalizeAllowedSubagentRoles([' researcher ', 'researcher', 'bad id!', '*']), ['researcher', '*']);
  assert.deepEqual(normalizeAllowedSubagentRoles([]), []);
  // null policy = unrestricted (backward compatible)
  assert.equal(isSubagentRoleAllowed(null, 'chief', 'operator'), true);
  // self-delegation is always allowed
  assert.equal(isSubagentRoleAllowed([], 'developer', 'developer'), true);
  assert.equal(isSubagentRoleAllowed([], 'developer', 'operator'), false);
  assert.equal(isSubagentRoleAllowed(['researcher'], 'chief', 'researcher'), true);
  assert.equal(isSubagentRoleAllowed(['researcher'], 'chief', 'operator'), false);
  assert.equal(isSubagentRoleAllowed(['*'], 'chief', 'operator'), true);
});

test('HTTP: allowedSubagentRoles policy is enforced on spawn/reuse with 403 + audit, null keeps legacy behaviour', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-subpolicy-'));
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
  const spawn = (body) =>
    sendHttp(port, { method: 'POST', path: `/api/agent-chat/rooms/${encodeURIComponent(dmId)}/subagents`, headers: auth, body });

  const policyPath = '/api/agent-chat/roles/developer/subagent-policy';
  const g0 = await sendHttp(port, { path: policyPath, headers: auth });
  assert.equal(g0.status, 200);
  assert.equal(g0.json.allowedSubagentRoles, null);

  const bad = await sendHttp(port, { method: 'PUT', path: policyPath, headers: auth, body: { allowedSubagentRoles: ['ghost_role'] } });
  assert.equal(bad.status, 400);

  const put = await sendHttp(port, { method: 'PUT', path: policyPath, headers: auth, body: { allowedSubagentRoles: ['researcher'] } });
  assert.equal(put.status, 200);
  assert.deepEqual(put.json.allowedSubagentRoles, ['researcher']);

  const denied = await spawn({ roleId: 'operator', prompt: '重启 pveproxy' });
  assert.equal(denied.status, 403);
  assert.match(denied.json.error, /不允许派生/);
  const list1 = await sendHttp(port, { path: `/api/agent-chat/rooms/${encodeURIComponent(dmId)}/subagents`, headers: auth });
  assert.equal(list1.json.subagents.length, 0, 'denied spawn must not create a subagent row');

  const ok = await spawn({ roleId: 'researcher', prompt: '调研 ACP 重试策略' });
  assert.equal(ok.status, 201);
  const self = await spawn({ roleId: 'developer', prompt: '自己拆一个子任务', forceNew: true });
  assert.equal(self.status, 201, 'self-delegation always allowed');

  const audits = app.db.listAudits({ limit: 50, module: 'agent_chat' });
  const denial = audits.find((a) => a.action === 'subagent_spawn_denied');
  assert.ok(denial, 'denial is audited');
  assert.match(String(denial.detail), /developer.*operator/);
  assert.equal(denial.status, 'error');

  const clear = await sendHttp(port, { method: 'PUT', path: policyPath, headers: auth, body: { allowedSubagentRoles: null } });
  assert.equal(clear.status, 200);
  assert.equal(clear.json.allowedSubagentRoles, null);
  const okAfter = await spawn({ roleId: 'operator', prompt: '巡检', forceNew: true });
  assert.equal(okAfter.status, 201);
});
