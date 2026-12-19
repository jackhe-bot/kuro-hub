import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import {
  createStorageAdapter,
  renderArtifactPath,
  resolveSafeLocalPath,
  signS3Request,
} from '../server/lib/artifact-storage.mjs';
import {
  ASSISTANT_ROOM_ID,
  DEFAULT_ROOM_ID,
  DEFAULT_STORAGE_TARGET_ID,
  assembleRoomContext,
  extractTodosFromReply,
  parseSkillMarkdown,
} from '../server/routes/agent-chat.mjs';

// Valid 1x1 transparent PNG
const VALID_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

function sendHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Connection: 'close', ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
      if (!reqHeaders['Content-Type'] && typeof body === 'object' && !Buffer.isBuffer(body)) {
        reqHeaders['Content-Type'] = 'application/json';
      }
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const text = buffer.toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // binary / non-json
          }
          resolve({ status: res.statusCode, headers: res.headers, buffer, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function loginSession(port, username = 'admin', password = 'TestPassword123!') {
  const res = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username, password },
  });
  assert.equal(res.status, 200);
  const cookies = Array.isArray(res.headers['set-cookie'])
    ? res.headers['set-cookie']
    : [res.headers['set-cookie']].filter(Boolean);
  const sess = cookies.find((c) => c.startsWith('homenet_session='));
  assert.ok(sess, 'expected session cookie');
  return sess.split(';')[0];
}

function createTestApp(dir, extraOverrides = {}) {
  return createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'true',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    ...extraOverrides,
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function startMockExternalStorageServer() {
  const store = new Map();
  const requests = [];
  const mkcols = [];

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyBuf = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://127.0.0.1');

    requests.push({
      method: req.method,
      pathname: url.pathname,
      search: url.search,
      headers: { ...req.headers },
      size: bodyBuf.length,
    });

    // 1) WebDAV mock under /dav/*
    if (url.pathname.startsWith('/dav')) {
      const expectedAuth = `Basic ${Buffer.from('davuser:davpass123', 'utf8').toString('base64')}`;
      if (req.headers.authorization !== expectedAuth) {
        res.writeHead(401);
        res.end('unauthorized');
        return;
      }
      if (req.method === 'PROPFIND' || req.method === 'OPTIONS') {
        res.writeHead(207, { 'Content-Type': 'application/xml' });
        res.end('<multistatus/>');
        return;
      }
      if (req.method === 'MKCOL') {
        mkcols.push(url.pathname);
        res.writeHead(201);
        res.end();
        return;
      }
      if (req.method === 'PUT') {
        store.set(`dav:${url.pathname}`, bodyBuf);
        res.writeHead(201);
        res.end();
        return;
      }
      if (req.method === 'GET') {
        const hit = store.get(`dav:${url.pathname}`);
        if (!hit) {
          res.writeHead(404);
          res.end('not found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(hit);
        return;
      }
      if (req.method === 'DELETE') {
        const existed = store.delete(`dav:${url.pathname}`);
        res.writeHead(existed ? 204 : 404);
        res.end();
        return;
      }
    }

    // 2) S3-compatible mock under /s3/*
    if (url.pathname.startsWith('/s3')) {
      const auth = String(req.headers.authorization || '');
      if (
        !auth.startsWith('AWS4-HMAC-SHA256 Credential=AKIA_TEST_KEY/') ||
        !req.headers['x-amz-date'] ||
        !req.headers['x-amz-content-sha256']
      ) {
        res.writeHead(403);
        res.end('invalid sigv4');
        return;
      }
      if (req.method === 'HEAD') {
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method === 'PUT') {
        store.set(`s3:${url.pathname}`, bodyBuf);
        res.writeHead(200, { ETag: '"mock-etag"' });
        res.end();
        return;
      }
      if (req.method === 'GET') {
        const hit = store.get(`s3:${url.pathname}`);
        if (!hit) {
          res.writeHead(404);
          res.end('NoSuchKey');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(hit);
        return;
      }
      if (req.method === 'DELETE') {
        store.delete(`s3:${url.pathname}`);
        res.writeHead(204);
        res.end();
        return;
      }
    }

    // 3) Custom HTTP Webhook mock under /hook/*
    if (url.pathname.startsWith('/hook')) {
      if (req.headers.authorization !== 'Bearer hook-secret-xyz' || req.headers['x-custom-tag'] !== 'homelab') {
        res.writeHead(401);
        res.end('unauthorized');
        return;
      }
      if (url.pathname === '/hook/health' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      const key = url.pathname.replace(/^\/hook\/objects\//, '');
      if (req.method === 'PUT' || req.method === 'POST') {
        store.set(`hook:${key}`, bodyBuf);
        res.writeHead(201);
        res.end('stored');
        return;
      }
      if (req.method === 'GET') {
        const hit = store.get(`hook:${key}`);
        if (!hit) {
          res.writeHead(404);
          res.end('missing');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(hit);
        return;
      }
      if (req.method === 'DELETE') {
        store.delete(`hook:${key}`);
        res.writeHead(204);
        res.end();
        return;
      }
    }

    res.writeHead(404);
    res.end('not found');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        store,
        requests,
        mkcols,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function startMockMultimodalGateway({ onChat }) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : null;
    requests.push({ method: req.method, url: req.url, body });
    const respond = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.url === '/v1/models') {
      return respond(200, { data: [{ id: 'antigravity/gemini-4-neon' }] });
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      const reply = onChat ? onChat(body) : '收到回复';
      return respond(200, {
        id: 'chatcmpl-mm-1',
        object: 'chat.completion',
        model: body?.model || 'antigravity/gemini-4-neon',
        choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 210, completion_tokens: 95, total_tokens: 305 },
      });
    }
    return respond(404, { error: 'not found' });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

// =============================================================================
// 1. Unit tests: path template, path traversal guard, SigV4, todo & SKILL.md parser
// =============================================================================

test('artifact-storage unit: path template rendering, local path traversal guard, SigV4 signing & parsers', () => {
  const fixedDate = new Date('2026-12-05T08:00:00Z');
  const rendered = renderArtifactPath('{room}/{YYYY-MM-DD}/{title}-{shortId}.{ext}', {
    room: 'PVE排障室',
    type: 'report',
    title: '磁盘健康报告',
    shortId: 'ab12cd34',
    ext: 'md',
    now: fixedDate,
  });
  assert.equal(rendered, 'PVE排障室/2026-12-05/磁盘健康报告-ab12cd34.md');

  // Traversal segments must be rejected
  assert.throws(() => resolveSafeLocalPath('/tmp/safe-root', '../escape.txt'), /路径穿越/);
  assert.throws(() => resolveSafeLocalPath('/tmp/safe-root', 'a/../../escape.txt'), /路径穿越/);

  // AWS SigV4 deterministic signature format
  const signed = signS3Request({
    method: 'PUT',
    url: 'http://127.0.0.1:9000/my-bucket/room/2026-12-05/test.md',
    region: 'us-east-1',
    accessKeyId: 'AKIA_TEST',
    secretAccessKey: 'SECRET_TEST',
    payload: Buffer.from('hello s3', 'utf8'),
    contentType: 'text/markdown',
    now: fixedDate,
  });
  assert.match(
    signed.headers.Authorization,
    /^AWS4-HMAC-SHA256 Credential=AKIA_TEST\/20261205\/us-east-1\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/
  );
  assert.equal(signed.headers['x-amz-date'], '20261205T080000Z');

  // extractTodosFromReply: ignores chitchat & strictly strips low-level tool names
  assert.deepEqual(extractTodosFromReply('- [ ] 随便一个待办', { isChitchat: true }), []);
  const todos = extractTodosFromReply(
    [
      '- [ ] 检查 PVE 宿主机磁盘 SMART 状态',
      '- [x] 完成 Nginx 反向代理证书续签验证',
      '- [ ] dispatch task via context_loader',
      '- [ ] call mcp_read_snapshot and workspace_analyzer',
    ].join('\n'),
    { isChitchat: false, roleId: 'operator', roleName: '运维员' }
  );
  assert.equal(todos.length, 2);
  assert.equal(todos[0].title, '检查 PVE 宿主机磁盘 SMART 状态');
  assert.equal(todos[0].status, 'todo');
  assert.equal(todos[1].status, 'done');

  // SKILL.md frontmatter parser
  const parsedSkill = parseSkillMarkdown(`---
name: 家庭网络巡检专家
description: 自动核对 PVE 与 OpenLucky 证书健康
command: /巡检
category: ops
---
每次排查网络故障时，必须先核对上游连通性、证书剩余天数与 WAF 拦截计数。`);
  assert.equal(parsedSkill.name, '家庭网络巡检专家');
  assert.equal(parsedSkill.command, '/巡检');
  assert.equal(parsedSkill.category, 'ops');
  assert.ok(parsedSkill.instruction.includes('证书剩余天数'));
});

// =============================================================================
// 2. External Storage Protocols: local / webdav / s3 / http end-to-end mock loop
// =============================================================================

test('artifact-storage adapters: local, webdav, s3 (SigV4) & http full put/get/delete/testConnection', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-storage-adapters-'));
  const mock = await startMockExternalStorageServer();
  try {
    // 1) local
    const localAdapter = createStorageAdapter({ protocol: 'local', config: { rootDir: tmpDir } });
    const localTest = await localAdapter.testConnection();
    assert.equal(localTest.ok, true);
    const localPut = await localAdapter.putObject({
      storagePath: 'room-a/2026-12-05/report-11223344.md',
      buffer: Buffer.from('# Local Report', 'utf8'),
    });
    assert.equal(fs.existsSync(localPut.absolutePath), true);
    assert.equal((await localAdapter.getObject({ storagePath: localPut.storagePath })).toString('utf8'), '# Local Report');
    assert.equal((await localAdapter.deleteObject({ storagePath: localPut.storagePath })).deleted, true);
    assert.equal(fs.existsSync(localPut.absolutePath), false);

    // 2) webdav
    const davAdapter = createStorageAdapter({
      protocol: 'webdav',
      config: {
        baseUrl: `${mock.url}/dav`,
        rootPath: 'homenet-artifacts',
        username: 'davuser',
        password: 'davpass123',
      },
    });
    assert.equal((await davAdapter.testConnection()).ok, true);
    const davPath = '协作室/2026-12-05/dav-test.txt';
    await davAdapter.putObject({ storagePath: davPath, buffer: Buffer.from('hello webdav', 'utf8'), contentType: 'text/plain' });
    assert.ok(mock.mkcols.length >= 2, 'WebDAV adapter should MKCOL parent directories');
    assert.equal((await davAdapter.getObject({ storagePath: davPath })).toString('utf8'), 'hello webdav');
    assert.equal((await davAdapter.deleteObject({ storagePath: davPath })).deleted, true);

    // 3) s3 (AWS SigV4)
    const s3Adapter = createStorageAdapter({
      protocol: 's3',
      config: {
        endpoint: `${mock.url}/s3`,
        region: 'ap-east-1',
        bucket: 'homelab-artifacts',
        prefix: 'hub',
        forcePathStyle: true,
        accessKeyId: 'AKIA_TEST_KEY',
        secretAccessKey: 'SECRET_TEST_VALUE',
      },
    });
    assert.equal((await s3Adapter.testConnection()).ok, true);
    const s3Path = 'dev/2026-12-05/sigv4.json';
    await s3Adapter.putObject({ storagePath: s3Path, buffer: Buffer.from('{"s3":true}', 'utf8'), contentType: 'application/json' });
    assert.equal((await s3Adapter.getObject({ storagePath: s3Path })).toString('utf8'), '{"s3":true}');
    assert.equal((await s3Adapter.deleteObject({ storagePath: s3Path })).deleted, true);

    // 4) custom http webhook
    const httpAdapter = createStorageAdapter({
      protocol: 'http',
      config: {
        uploadUrl: `${mock.url}/hook/objects/{path}`,
        uploadMethod: 'PUT',
        downloadUrlTemplate: `${mock.url}/hook/objects/{path}`,
        deleteUrlTemplate: `${mock.url}/hook/objects/{path}`,
        testUrl: `${mock.url}/hook/health`,
        authHeader: 'Bearer hook-secret-xyz',
        headersJson: JSON.stringify({ 'X-Custom-Tag': 'homelab' }),
      },
    });
    assert.equal((await httpAdapter.testConnection()).ok, true);
    const httpPath = 'ops/2026-12-05/hook.log';
    await httpAdapter.putObject({ id: 'art-1', storagePath: httpPath, filename: 'hook.log', buffer: Buffer.from('hook ok', 'utf8'), contentType: 'text/plain' });
    assert.equal((await httpAdapter.getObject({ id: 'art-1', storagePath: httpPath, filename: 'hook.log' })).toString('utf8'), 'hook ok');
    assert.equal((await httpAdapter.deleteObject({ id: 'art-1', storagePath: httpPath, filename: 'hook.log' })).deleted, true);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// =============================================================================
// 3. Full REST API: Storage targets, upload magic check, channel disband preserves artifacts,
//    TodoList CRUD, Skill Management Center & Auto-Compaction > 85%
// =============================================================================

test('REST API: upload magic validation, channel disband keeps files & room_disbanded=1, todos CRUD, skills center & external target', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-wave3-rest-'));
  const mockExt = await startMockExternalStorageServer();
  const app = createTestApp(dir, { DEMO_MODE: 'true' });
  const { port } = await app.start();
  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // A) Default storage target & artifact rules
    const targetsRes = await sendHttp(port, { path: '/api/agent-chat/storage-targets', headers: authHeaders });
    assert.equal(targetsRes.status, 200);
    assert.ok(targetsRes.json.targets.some((t) => t.id === DEFAULT_STORAGE_TARGET_ID && t.isDefault));

    // Cannot delete default local target
    const delDefaultTarget = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/storage-targets/${DEFAULT_STORAGE_TARGET_ID}`,
      headers: authHeaders,
    });
    assert.equal(delDefaultTarget.status, 409);

    // Create external S3 target, verify secret masking & secret preservation on update
    const createS3 = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/storage-targets',
      headers: authHeaders,
      body: {
        name: '家庭 MinIO 对象存储',
        protocol: 's3',
        config: {
          endpoint: `${mockExt.url}/s3`,
          region: 'us-east-1',
          bucket: 'hub-bucket',
          accessKeyId: 'AKIA_TEST_KEY',
          secretAccessKey: 'SUPER_SECRET_KEY_9999',
        },
      },
    });
    assert.equal(createS3.status, 201);
    const s3TargetId = createS3.json.target.id;
    assert.equal(createS3.json.target.hasSecret, true);
    assert.equal(createS3.json.target.config.secretAccessKey.includes('SUPER_SECRET_KEY_9999'), false);
    assert.ok(createS3.json.target.config.secretAccessKey.includes('****'));

    // Update target with masked secret -> preserves real secret -> testConnection succeeds!
    const updS3 = await sendHttp(port, {
      method: 'PUT',
      path: `/api/agent-chat/storage-targets/${s3TargetId}`,
      headers: authHeaders,
      body: {
        name: '家庭 MinIO (已更新)',
        config: {
          endpoint: `${mockExt.url}/s3`,
          region: 'us-east-1',
          bucket: 'hub-bucket',
          accessKeyId: 'AKIA_TEST_KEY',
          secretAccessKey: createS3.json.target.config.secretAccessKey,
        },
      },
    });
    assert.equal(updS3.status, 200);

    const testS3 = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/storage-targets/${s3TargetId}/test`,
      headers: authHeaders,
    });
    assert.equal(testS3.status, 200);
    assert.equal(testS3.json.ok, true);

    // B) Upload valid PNG & text log to local default target + spoofed PNG rejected
    const badPng = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/upload',
      headers: authHeaders,
      body: {
        roomId: DEFAULT_ROOM_ID,
        filename: 'fake.png',
        mimeType: 'image/png',
        dataBase64: Buffer.from('not a real png file at all', 'utf8').toString('base64'),
      },
    });
    assert.equal(badPng.status, 400);
    assert.ok(badPng.json.error.includes('魔数'));

    const upImg = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/upload',
      headers: authHeaders,
      body: {
        roomId: DEFAULT_ROOM_ID,
        filename: '拓扑截图.png',
        mimeType: 'image/png',
        dataBase64: VALID_PNG_BUFFER.toString('base64'),
      },
    });
    assert.equal(upImg.status, 201);
    const imgArt = upImg.json.artifact;
    assert.equal(imgArt.category, 'image');
    assert.equal(imgArt.label, '图片1');
    assert.equal(/[🖼️📄]/u.test(imgArt.label), false);
    assert.equal(imgArt.roomTitle, '家庭网络中枢协作室');
    assert.equal(imgArt.roomName, '家庭网络中枢协作室');
    assert.ok(fs.existsSync(imgArt.absolutePath), 'uploaded PNG must be persisted on disk');
    assert.match(imgArt.storagePath, /^uploads\/家庭网络中枢协作室-[0-9a-f]{6}\/\d{4}-\d{2}-\d{2}\/.+\.png$/);

    // Download & inline content check
    const dlImg = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${imgArt.id}/content?download=1`,
      headers: authHeaders,
    });
    assert.equal(dlImg.status, 200);
    assert.equal(dlImg.headers['x-content-type-options'], 'nosniff');
    assert.ok(String(dlImg.headers['content-disposition']).startsWith('attachment;'));
    assert.deepEqual(dlImg.buffer, VALID_PNG_BUFFER);

    // Upload a log file
    const upLog = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/upload',
      headers: authHeaders,
      body: {
        roomId: DEFAULT_ROOM_ID,
        filename: 'nginx.log',
        mimeType: 'text/plain',
        dataBase64: Buffer.from('2026/12/05 [error] upstream timed out on 192.168.31.12:4400\n', 'utf8').toString('base64'),
      },
    });
    assert.equal(upLog.status, 201);
    assert.equal(upLog.json.artifact.label, 'nginx.log');
    assert.equal(/[🖼️📄]/u.test(upLog.json.artifact.label), false);
    assert.ok(upLog.json.artifact.excerpt.includes('upstream timed out'));

    // GET /api/agent-chat/artifacts/:id returns both top-level textContent & artifact.content + roomName alias
    const logDetail = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${upLog.json.artifact.id}`,
      headers: authHeaders,
    });
    assert.equal(logDetail.status, 200);
    assert.ok(typeof logDetail.json.textContent === 'string' && logDetail.json.textContent.includes('upstream timed out'));
    assert.equal(logDetail.json.artifact.content, logDetail.json.textContent);
    assert.equal(logDetail.json.artifact.roomTitle, '家庭网络中枢协作室');
    assert.equal(logDetail.json.artifact.roomName, '家庭网络中枢协作室');

    const imgDetail = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${imgArt.id}`,
      headers: authHeaders,
    });
    assert.equal(imgDetail.status, 200);
    assert.equal(imgDetail.json.textContent, null);

    // C) Disband DEFAULT_ROOM_ID (#channel) -> 200 OK, disk file & DB records preserved with roomDisbanded=true
    //    while ASSISTANT_ROOM_ID still returns 409!
    const delAssist = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}`,
      headers: authHeaders,
    });
    assert.equal(delAssist.status, 409);

    const disbandDef = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/rooms/${DEFAULT_ROOM_ID}`,
      headers: authHeaders,
    });
    assert.equal(disbandDef.status, 200);
    assert.equal(disbandDef.json.artifactsPreserved, true);

    assert.equal(fs.existsSync(imgArt.absolutePath), true, 'disk artifact MUST survive channel disbanding');
    const afterDisbandList = await sendHttp(port, {
      path: `/api/agent-chat/artifacts?roomId=${DEFAULT_ROOM_ID}`,
      headers: authHeaders,
    });
    assert.equal(afterDisbandList.status, 200);
    const preservedImg = afterDisbandList.json.artifacts.find((a) => a.id === imgArt.id);
    assert.ok(preservedImg, 'DB artifact index MUST survive channel disbanding');
    assert.equal(preservedImg.roomDisbanded, true);
    assert.equal(preservedImg.roomTitle, '家庭网络中枢协作室');
    assert.equal(preservedImg.roomName, '家庭网络中枢协作室');

    // PATCH pin/rename & DELETE ?keepFile=1 keeps disk file while removing index
    const pinArt = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/artifacts/${imgArt.id}`,
      headers: authHeaders,
      body: { title: '核心拓扑归档图', pinned: true },
    });
    assert.equal(pinArt.status, 200);
    assert.equal(pinArt.json.artifact.pinned, true);
    assert.equal(pinArt.json.artifact.title, '核心拓扑归档图');

    const delKeep = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/artifacts/${imgArt.id}?keepFile=1`,
      headers: authHeaders,
    });
    assert.equal(delKeep.status, 200);
    assert.equal(delKeep.json.fileDeleted, false);
    assert.equal(fs.existsSync(imgArt.absolutePath), true);

    // D) TodoList CRUD + chitchat produces zero todos
    const newCh = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: authHeaders,
      body: { name: '任务与技能验收频道' },
    });
    assert.equal(newCh.status, 201);
    const chId = newCh.json.room.id;

    // Chitchat "你好" -> zero todos
    const hiRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${chId}/messages`,
      headers: authHeaders,
      body: { content: '你好' },
    });
    assert.equal(hiRes.status, 201);
    await sleep(90);
    const todosAfterHi = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${chId}/todos`,
      headers: authHeaders,
    });
    assert.equal(todosAfterHi.status, 200);
    assert.deepEqual(todosAfterHi.json.todos, []);

    // Create batch todos, update status, read via GET messages, delete one
    const addTodos = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${chId}/todos`,
      headers: authHeaders,
      body: {
        items: [
          { title: '整理 Nginx 502 错误日志', assigneeRoleId: 'operator', assigneeName: '运维员' },
          { title: '编写连接池回归测试', status: 'in_progress', assigneeRoleId: 'developer', assigneeName: '开发员' },
        ],
      },
    });
    assert.equal(addTodos.status, 201);
    assert.equal(addTodos.json.todos.length, 2);
    const todo1Id = addTodos.json.todos[0].id;

    const patchTodo = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/rooms/${chId}/todos/${todo1Id}`,
      headers: authHeaders,
      body: { status: 'done' },
    });
    assert.equal(patchTodo.status, 200);
    assert.equal(patchTodo.json.todo.status, 'done');

    const msgsWithTodos = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${chId}/messages`,
      headers: authHeaders,
    });
    assert.equal(msgsWithTodos.status, 200);
    assert.equal(msgsWithTodos.json.todos.length, 2);

    const delTodo = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/rooms/${chId}/todos/${todo1Id}`,
      headers: authHeaders,
    });
    assert.equal(delTodo.status, 200);
    assert.equal(delTodo.json.todos.length, 1);

    // E) Skill Management Center: SKILL.md import -> bind role -> GET /roles aggregates -> Prompt injection -> update/delete
    const importSkill = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/skills',
      headers: authHeaders,
      body: {
        markdown: `---\nname: 极简安全审计\ndescription: 检查权限边界与 SQL 注入\n---\n回复任何代码变更前必须核对参数校验与最小权限原则。`,
        roleIds: ['developer'],
      },
    });
    assert.equal(importSkill.status, 201);
    const skillId = importSkill.json.skill.id;
    assert.equal(importSkill.json.skill.source, 'imported');
    assert.deepEqual(importSkill.json.skill.roleIds, ['developer']);

    // GET /roles aggregates bound skills onto developer
    const rolesRes = await sendHttp(port, { path: '/api/agent-chat/roles', headers: authHeaders });
    assert.equal(rolesRes.status, 200);
    const devRole = rolesRes.json.roles.find((r) => r.id === 'developer');
    assert.ok(devRole.skills.some((s) => s.id === skillId && s.name === '极简安全审计'));

    // assembleRoomContext automatically injects bound skills into developer's prompt
    const assembled = assembleRoomContext({
      room: { id: chId, name: '技能验收', defaultRoleId: 'developer', contextBudgetTokens: 12000 },
      messages: [],
      roles: rolesRes.json.roles,
      targetRoleId: 'developer',
    });
    assert.ok(assembled.promptContext.includes('[角色已装配技能 Skills'));
    assert.ok(assembled.promptContext.includes('极简安全审计'));
    assert.ok(assembled.promptContext.includes('最小权限原则'));

    // Update skill & delete skill
    const updSkill = await sendHttp(port, {
      method: 'PUT',
      path: `/api/agent-chat/skills/${skillId}`,
      headers: authHeaders,
      body: { name: '极简安全审计 V2', roleIds: ['developer', 'reviewer'] },
    });
    assert.equal(updSkill.status, 200);
    assert.equal(updSkill.json.skill.name, '极简安全审计 V2');

    const delSkill = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/agent-chat/skills/${skillId}`,
      headers: authHeaders,
    });
    assert.equal(delSkill.status, 200);
    const rolesAfterDel = await sendHttp(port, { path: '/api/agent-chat/roles', headers: authHeaders });
    assert.equal(
      rolesAfterDel.json.roles.find((r) => r.id === 'developer').skills.some((s) => s.id === skillId),
      false
    );
  } finally {
    await app.stop();
    await mockExt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 4. Multimodal attachmentIds + Auto-archive Generated Report + Auto-Todo + >85% Auto-Compact
// =============================================================================

test('Multimodal attachmentIds injection, auto-archived AI report, auto-extracted todos & >85% auto role compaction', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-mm-auto-'));
  const longReportReply = [
    '# HomeNet 网络巡检深度报告',
    '',
    '根据你上传的拓扑截图与 Nginx 日志，核心定位结论如下：',
    '- 上游节点 192.168.31.12:4400 在高峰时段出现连接池排队超时，具体表现为短时间内大量并发请求耗尽默认 keepalive 连接配额，导致 Nginx 反代层频繁返回 502 Bad Gateway 错误，需要调整 keepalive 与上游超时阈值。',
    '- 证书链路完整且签名正常，当前剩余有效期大于 60 天，无中间证书缺失或即将过期风险，OpenLucky TLS 握手耗时保持在 18ms 以内。',
    '- PVE 宿主机磁盘 SMART 指标及内存水位均处于安全区间，建议立即应用限流规则与连接池调优脚本，并在 10 分钟后持续复核 502 错误率是否归零，确保家庭网络核心入口稳定可用。',
    '- 针对代理上游连接复用策略，建议在 OpenLucky 与反代配置中同时启用 HTTP/1.1 Keep-Alive、设置合理的最大空闲连接数并增加 502 瞬断自动重试，同时保留 5xx 告警阈值监控以便第一时间捕捉后续异常波动。',
    '',
    '## 后续执行清单',
    '- [x] 完成 Nginx 错误日志归因分析',
    '- [ ] 调整反向代理 keepalive 连接数上限至 128',
    '- [ ] 验证高峰期 502 报错归零',
  ].join('\n');

  const mockGw = await startMockMultimodalGateway({
    onChat: () => longReportReply,
  });
  const app = createTestApp(dir, {
    DEMO_MODE: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_URL: mockGw.url,
    MODEL_GATEWAY_API_KEY: 'sk-mm-test-key',
  });
  const { port } = await app.start();
  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // Upload 1 PNG image + 1 log text file
    const upPng = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/upload',
      headers: authHeaders,
      body: {
        roomId: ASSISTANT_ROOM_ID,
        filename: 'net-graph.png',
        mimeType: 'image/png',
        dataBase64: VALID_PNG_BUFFER.toString('base64'),
      },
    });
    assert.equal(upPng.status, 201);

    const upLog = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/upload',
      headers: authHeaders,
      body: {
        roomId: ASSISTANT_ROOM_ID,
        filename: 'nginx.log',
        mimeType: 'text/plain',
        dataBase64: Buffer.from('[error] 502 Bad Gateway upstream 192.168.31.12:4400', 'utf8').toString('base64'),
      },
    });
    assert.equal(upLog.status, 201);

    // Send message with attachmentIds -> triggers multimodal payload to gateway
    const sendRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
      body: {
        content: '请结合这张图和日志帮我排查 502 原因并生成完整排查报告',
        attachmentIds: [upPng.json.artifact.id, upLog.json.artifact.id],
        disableAutoSpawn: true,
      },
    });
    assert.equal(sendRes.status, 201);
    assert.equal(sendRes.json.userMessage.attachments.length, 2);

    await sleep(160);

    // 1) Verify Model Gateway received OpenAI multimodal content array with BOTH text excerpt & image_url data URI
    const chatReq = mockGw.requests.find((r) => r.url === '/v1/chat/completions');
    assert.ok(chatReq, 'expected chat completions call');
    const lastMsg = chatReq.body.messages.at(-1);
    assert.equal(lastMsg.role, 'user');
    assert.ok(Array.isArray(lastMsg.content), 'expected multimodal content array for image attachment');
    const textPart = lastMsg.content.find((p) => p.type === 'text');
    const imgPart = lastMsg.content.find((p) => p.type === 'image_url');
    assert.ok(textPart.text.includes('[用户引用文件 nginx.log (nginx.log)]:'));
    assert.ok(textPart.text.includes('502 Bad Gateway'));
    assert.ok(imgPart.image_url.url.startsWith('data:image/png;base64,'));

    // 2) Verify AI long Markdown report was auto-archived on disk & todos auto-extracted!
    const pollRes = await sendHttp(port, {
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: authHeaders,
    });
    assert.equal(pollRes.status, 200);
    const agentDone = pollRes.json.messages.find((m) => m.senderType === 'agent');
    assert.equal(agentDone.status, 'completed');
    assert.ok(agentDone.artifacts.length >= 1, 'long Markdown report should auto-archive');
    // Markdown checkboxes inside AI replies must NOT be auto-scraped into agent_chat_todos (Choice A2)
    assert.equal(
      pollRes.json.todos.some((t) => String(t.title || '').includes('完成 Nginx 错误日志归因分析')),
      false,
      'Markdown checkboxes in AI reply must NOT auto-insert into agent_chat_todos'
    );
    assert.equal(
      pollRes.json.todos.some((t) => String(t.title || '').includes('调整反向代理 keepalive 连接数上限')),
      false,
      'unchecked Markdown checkboxes in AI reply must NOT auto-insert into agent_chat_todos'
    );

    // 3) Automation-First: when a role exceeds 85% budget, next dispatch auto-compacts silently
    const tightRoom = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: authHeaders,
      body: {
        name: '自动压缩触发测试房',
        contextBudgetTokens: 1000,
        defaultRoleId: 'developer',
        memberRoleIds: ['chief', 'developer'],
      },
    });
    assert.equal(tightRoom.status, 201);
    const tightId = tightRoom.json.room.id;

    // Seed heavy prior developer messages (> 85% of 1000 tokens = > 850 tokens)
    const t0 = new Date(Date.now() - 10_000).toISOString();
    app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'user', 'admin', 'admin', '', 1, ?, 'completed', '', 'null', 'mention', 'seed', '', 0, '', '[]', 'null', 'null', 'null', '{}', ?, ?)
      `)
      .run('msg-heavy-u1', tightId, '@developer ' + '历史长篇需求分析内容'.repeat(90), t0, t0);
    app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'developer', '开发员', 'developer', 1, ?, 'completed', 'msg-heavy-u1', 'null', 'mention', 'seed', '', 0, '', '[]', 'null', 'null', 'null', '{}', ?, ?)
      `)
      .run('msg-heavy-a1', tightId, '历史长篇架构输出详情'.repeat(90), t0, t0);

    const nextDispatch = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${tightId}/messages`,
      headers: authHeaders,
      body: { content: '@developer 请给出最终精简结论', skipAutoDivider: true },
    });
    assert.equal(nextDispatch.status, 201);
    const devRoleCtx = nextDispatch.json.contextStats.roleContexts.find((r) => r.roleId === 'developer');
    assert.ok(devRoleCtx.compactCount >= 1, 'role context > 85% should auto-compact silently before dispatch');
  } finally {
    await app.stop();
    await mockGw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// 5. QA Audit Fixes: Usage Totals == Provider Sum (P1-7) & Demo PVE Memory Consistency (P1-9)
// =============================================================================

test('QA Audit: usage totals match sum of providerQuotas & demo PVE guests report consistent memoryUsage', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-qa-audit-'));
  const app = createTestApp(dir, { DEMO_MODE: 'true' });
  const { port } = await app.start();
  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // P1-7: Verify mathematical consistency across 7/30/90 days
    for (const days of [7, 30, 90]) {
      const usageRes = await sendHttp(port, {
        path: `/api/agent-chat/usage?days=${days}`,
        headers: authHeaders,
      });
      assert.equal(usageRes.status, 200);
      const totals = usageRes.json.gatewayUsage.totals;
      const providers = usageRes.json.providerQuotas;
      const daily = usageRes.json.gatewayUsage.daily;

      const sumProvReq = providers.reduce((s, p) => s + p.requests, 0);
      const sumProvFail = providers.reduce((s, p) => s + p.failedRequests, 0);
      const sumProvOk = providers.reduce((s, p) => s + p.successfulRequests, 0);
      const sumDailyReq = daily.reduce((s, d) => s + d.requests, 0);
      const sumDailyFail = daily.reduce((s, d) => s + d.failedRequests, 0);

      assert.equal(totals.requests, sumProvReq, `days=${days} totals.requests must equal sum(providerQuotas.requests)`);
      assert.equal(totals.failedRequests, sumProvFail, `days=${days} totals.failedRequests must equal sum(providerQuotas.failedRequests)`);
      assert.equal(totals.successfulRequests, sumProvOk, `days=${days} totals.successfulRequests must equal sum(providerQuotas.successfulRequests)`);
      assert.equal(totals.requests, totals.successfulRequests + totals.failedRequests);
      assert.equal(totals.requests, sumDailyReq, `days=${days} totals.requests must equal sum(daily.requests)`);
      assert.equal(totals.failedRequests, sumDailyFail, `days=${days} totals.failedRequests must equal sum(daily.failedRequests)`);
    }

    // P1-9: Demo PVE overview & guest detail both return reported memoryUsage matching memPct
    const pveOv = await sendHttp(port, { path: '/api/pve/overview', headers: authHeaders });
    assert.equal(pveOv.status, 200);
    assert.equal(pveOv.json.vms.length, 4);
    for (const vm of pveOv.json.vms) {
      assert.equal(vm.memoryUsage?.status, 'reported', `demo vm ${vm.vmid} must report memoryUsage`);
      assert.equal(vm.memoryUsage.usedPct, vm.memPct, `demo vm ${vm.vmid} memoryUsage.usedPct must equal memPct`);
      assert.equal(vm.memoryUsage.usedBytes, vm.mem);
      assert.equal(vm.memoryUsage.totalBytes, vm.maxmem);
    }

    const detailRes = await sendHttp(port, {
      path: '/api/pve/nodes/pve-demo/qemu/100/detail?hostId=demo',
      headers: authHeaders,
    });
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.json.memoryUsage?.status, 'reported');
    assert.equal(detailRes.json.memoryUsage.usedPct, detailRes.json.memPct);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
