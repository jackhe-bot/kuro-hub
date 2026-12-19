import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../server/config.mjs';
import { createApp } from '../server/index.mjs';
import {
  DEFAULT_ARTIFACT_RULES,
  VALID_ARTIFACT_CATEGORIES,
  previewArtifactPathTemplate,
  pruneEmptyParentDirs,
  renderArtifactPath,
} from '../server/lib/artifact-storage.mjs';
import { buildZipBuffer, crc32, parseZipEntries } from '../server/lib/mini-zip.mjs';
import {
  ASSISTANT_ROOM_ID,
  DEFAULT_ROOM_ID,
  DEFAULT_STORAGE_TARGET_ID,
  maybeAutoArchiveGeneratedArtifact,
} from '../server/routes/agent-chat.mjs';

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
            // non-json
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
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    ...extraOverrides,
  });
}

// =============================================================================
// 1. Unit tests: {role} template rendering, config root, VALID_ARTIFACT_CATEGORIES & pruneEmptyParentDirs
// =============================================================================

test('agent-artifacts unit: {role} path template rendering (CJK, fallback, uploads), config root & pruneEmptyParentDirs', async () => {
  assert.equal(
    DEFAULT_ARTIFACT_RULES.pathTemplate,
    '{role}/{room}/{YYYY-MM-DD}/{title}-{shortId}.{ext}'
  );
  assert.equal(DEFAULT_ARTIFACT_RULES.retentionEnabled, true);
  assert.equal(DEFAULT_ARTIFACT_RULES.retentionDays, 30);
  assert.equal(DEFAULT_ARTIFACT_RULES.retentionProtectPinned, true);
  assert.equal(DEFAULT_ARTIFACT_RULES.retentionDeleteMode, 'file_and_record');
  assert.equal(VALID_ARTIFACT_CATEGORIES.has('html'), true);

  const fixedDate = new Date('2026-12-05T08:30:00Z');

  // CJK role name
  const cjkRendered = renderArtifactPath(DEFAULT_ARTIFACT_RULES.pathTemplate, {
    role: '开发员',
    room: '家庭网络中枢协作室',
    title: '拓扑巡检面板',
    shortId: 'aa11bb22',
    ext: 'html',
    now: fixedDate,
  });
  assert.equal(cjkRendered, '开发员/家庭网络中枢协作室/2026-12-05/拓扑巡检面板-aa11bb22.html');

  // Role with unsafe path chars sanitized
  const sanitizedRole = renderArtifactPath(DEFAULT_ARTIFACT_RULES.pathTemplate, {
    roleName: '运维专家 / PVE:Core',
    room: '排障室',
    title: '健康报告',
    shortId: 'cc33dd44',
    ext: 'md',
    now: fixedDate,
  });
  assert.equal(sanitizedRole, '运维专家-PVE-Core/排障室/2026-12-05/健康报告-cc33dd44.md');

  // Upload without role uses explicit 'uploads', missing role falls back to 'general'
  const uploadPath = renderArtifactPath(DEFAULT_ARTIFACT_RULES.pathTemplate, {
    role: 'uploads',
    room: '主助理-小黑',
    title: '截图',
    shortId: 'ee55ff66',
    ext: 'png',
    now: fixedDate,
  });
  assert.equal(uploadPath, 'uploads/主助理-小黑/2026-12-05/截图-ee55ff66.png');

  const fallbackRolePath = renderArtifactPath(DEFAULT_ARTIFACT_RULES.pathTemplate, {
    room: 'global',
    title: 'doc',
    shortId: '11223344',
    ext: 'txt',
    now: fixedDate,
  });
  assert.equal(fallbackRolePath, 'general/global/2026-12-05/doc-11223344.txt');

  // Preview helper includes default role segment and 6-char room UID suffix
  const preview = previewArtifactPathTemplate(DEFAULT_ARTIFACT_RULES.pathTemplate, { now: fixedDate });
  assert.match(preview, /^开发员\/家庭网络中枢协作室-[0-9a-f]{6}\/2026-12-05\/.+\.md$/);

  // loadConfig reads AGENT_ARTIFACTS_ROOT
  const customRoot = path.join(os.tmpdir(), 'kuro-custom-artifacts-root');
  const cfg = loadConfig({ skipDotEnv: true, AGENT_ARTIFACTS_ROOT: customRoot });
  assert.equal(cfg.agentArtifactsRoot, path.resolve(customRoot));

  // pruneEmptyParentDirs removes nested empty dirs and NEVER removes stopRootDir or non-empty siblings
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-prune-test-'));
  try {
    const deepFile = path.join(tmpRoot, '开发员', '协作室', '2026-10-01', 'old.md');
    const siblingDir = path.join(tmpRoot, '开发员', 'keep-room');
    const siblingFile = path.join(siblingDir, 'keep.md');
    fs.mkdirSync(path.dirname(deepFile), { recursive: true });
    fs.mkdirSync(siblingDir, { recursive: true });
    fs.writeFileSync(deepFile, 'old');
    fs.writeFileSync(siblingFile, 'keep');

    fs.unlinkSync(deepFile);
    const removed1 = await pruneEmptyParentDirs(deepFile, tmpRoot);
    assert.equal(removed1, 2); // 2026-10-01 and 协作室 removed
    assert.equal(fs.existsSync(path.join(tmpRoot, '开发员', '协作室')), false);
    assert.equal(fs.existsSync(path.join(tmpRoot, '开发员')), true); // still has keep-room
    assert.equal(fs.existsSync(siblingFile), true);

    // Delete sibling file -> removes keep-room & 开发员, NEVER removes tmpRoot!
    fs.unlinkSync(siblingFile);
    const removed2 = await pruneEmptyParentDirs(siblingFile, tmpRoot);
    assert.equal(removed2, 2);
    assert.equal(fs.existsSync(path.join(tmpRoot, '开发员')), false);
    assert.equal(fs.existsSync(tmpRoot), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// =============================================================================
// 2. HTML auto-archive (even with Markdown headings), PATCH html pin/rename,
//    AGENT_ARTIFACTS_ROOT wiring, enriched GET /artifacts & /:id, stats, rules & storageHealth
// =============================================================================

test('agent-artifacts REST: AGENT_ARTIFACTS_ROOT, HTML auto-archive + PATCH html, role/room/message enrichment & stats', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-art-data-'));
  const mountedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-art-fnos-'));
  const app = createTestApp(dataDir, { AGENT_ARTIFACTS_ROOT: mountedRoot });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // 1) GET /artifact-rules returns mounted AGENT_ARTIFACTS_ROOT + storageHealth + retention defaults
    const rulesRes = await sendHttp(port, {
      path: '/api/agent-chat/artifact-rules',
      headers: authHeaders,
    });
    assert.equal(rulesRes.status, 200);
    assert.equal(rulesRes.json.defaultLocalRoot, path.resolve(mountedRoot));
    assert.equal(rulesRes.json.dataArtifactsRoot, path.resolve(mountedRoot));
    assert.equal(rulesRes.json.rules.defaultLocalRoot, path.resolve(mountedRoot));
    assert.equal(rulesRes.json.rules.retentionEnabled, true);
    assert.equal(rulesRes.json.rules.retentionDays, 30);
    assert.equal(rulesRes.json.rules.retentionProtectPinned, true);
    assert.equal(rulesRes.json.rules.retentionDeleteMode, 'file_and_record');
    assert.equal(rulesRes.json.storageHealth.exists, true);
    assert.equal(rulesRes.json.storageHealth.writable, true);
    assert.equal(rulesRes.json.storageHealth.rootDir, path.resolve(mountedRoot));

    // Storage target test returns top-level AND nested fields
    const testTargetRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/storage-targets/${DEFAULT_STORAGE_TARGET_ID}/test`,
      headers: authHeaders,
    });
    assert.equal(testTargetRes.status, 200);
    assert.equal(testTargetRes.json.ok, true);
    assert.equal(typeof testTargetRes.json.latencyMs, 'number');
    assert.ok(testTargetRes.json.message.includes(path.resolve(mountedRoot)));
    assert.equal(testTargetRes.json.result.ok, true);
    assert.equal(testTargetRes.json.result.message, testTargetRes.json.message);

    // 2) PUT /artifact-rules validation & clamping
    const badModeRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/artifact-rules',
      headers: authHeaders,
      body: { retentionDeleteMode: 'invalid_mode' },
    });
    assert.equal(badModeRes.status, 400);

    const clampHighRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/artifact-rules',
      headers: authHeaders,
      body: {
        retentionEnabled: true,
        retentionDays: 99999,
        retentionProtectPinned: true,
        retentionDeleteMode: 'file_and_record',
      },
    });
    assert.equal(clampHighRes.status, 200);
    assert.equal(clampHighRes.json.rules.retentionDays, 3650);

    const clampLowRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/artifact-rules',
      headers: authHeaders,
      body: { retentionDays: 0 },
    });
    assert.equal(clampLowRes.status, 200);
    assert.equal(clampLowRes.json.rules.retentionDays, 1);

    // Restore 30 days
    const restoreRes = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/artifact-rules',
      headers: authHeaders,
      body: { retentionDays: 30, retentionEnabled: true, retentionProtectPinned: true },
    });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.json.rules.retentionDays, 30);

    // 3) Seed a source message & test maybeAutoArchiveGeneratedArtifact with HTML doc + Markdown headings
    const msgId = 'msg-html-source-1';
    const msgTs = new Date().toISOString();
    app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'developer', '开发员', 'developer', 1, ?, 'completed', '', 'null', 'mention', 'test', '', 0, '', '[]', 'null', 'null', 'null', '{}', ?, ?)
      `)
      .run(
        msgId,
        DEFAULT_ROOM_ID,
        '# 家庭网络交互看板说明\n\n已为你构建了实时交互页面，支持点击节点查看延迟与带宽曲线。',
        msgTs,
        msgTs
      );

    const htmlReplyWithHeadings = [
      '# 家庭网络监控页面',
      '',
      '以下是一份超过 300 字并且带有 Markdown 标题和完整 HTML 文档的回复内容，验证 HTML 自动归档优先级高于普通 Markdown 报告。'.repeat(4),
      '',
      '```html',
      '<!DOCTYPE html>',
      '<html lang="zh-CN">',
      '<head>',
      '  <meta charset="utf-8">',
      '  <title>网络拓扑监控台</title>',
      '  <style>body { font-family: sans-serif; padding: 16px; }</style>',
      '</head>',
      '<body>',
      '  <h1>HomeNet 实时拓扑</h1>',
      '  <div id="status">All nodes online</div>',
      '</body>',
      '</html>',
      '```',
    ].join('\n');

    const archivedHtmlList = await maybeAutoArchiveGeneratedArtifact({
      db: app.db,
      roomId: DEFAULT_ROOM_ID,
      messageId: msgId,
      roleId: 'developer',
      roleName: '开发员',
      content: htmlReplyWithHeadings,
      isChitchat: false,
    });
    assert.equal(archivedHtmlList.length, 1);
    assert.equal(archivedHtmlList[0].category, 'html');
    assert.equal(archivedHtmlList[0].title, '网络拓扑监控台');
    assert.match(archivedHtmlList[0].storagePath, /^开发员\/家庭网络中枢协作室-[0-9a-f]{6}\/\d{4}-\d{2}-\d{2}\/.+\.html$/);
    const htmlArtId = archivedHtmlList[0].id;

    // Verify file was written directly under mounted AGENT_ARTIFACTS_ROOT!
    const htmlDetailBefore = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${htmlArtId}`,
      headers: authHeaders,
    });
    assert.equal(htmlDetailBefore.status, 200);
    assert.ok(htmlDetailBefore.json.artifact.absolutePath.startsWith(path.resolve(mountedRoot)));
    assert.equal(fs.existsSync(htmlDetailBefore.json.artifact.absolutePath), true);

    // PATCH pin & rename on category='html' must succeed (no 400!)
    const patchHtml = await sendHttp(port, {
      method: 'PATCH',
      path: `/api/agent-chat/artifacts/${htmlArtId}`,
      headers: authHeaders,
      body: { title: '网络拓扑监控台 V2', pinned: true, category: 'html' },
    });
    assert.equal(patchHtml.status, 200);
    assert.equal(patchHtml.json.artifact.category, 'html');
    assert.equal(patchHtml.json.artifact.pinned, true);
    assert.equal(patchHtml.json.artifact.title, '网络拓扑监控台 V2');
    // Pinned item with protectPinned=true has no expiry
    assert.equal(patchHtml.json.artifact.expiresAt, '');
    assert.equal(patchHtml.json.artifact.daysRemaining, null);
    assert.equal(patchHtml.json.artifact.isExpired, false);

    // 4) Create an operator report in ASSISTANT_ROOM_ID + upload a PNG
    const postReport = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts',
      headers: authHeaders,
      body: {
        roomId: ASSISTANT_ROOM_ID,
        roleId: 'operator',
        category: 'report',
        title: 'PVE 巡检简报',
        filename: 'pve-check.md',
        content: '# PVE 巡检简报\n所有节点正常。',
      },
    });
    assert.equal(postReport.status, 201);
    assert.equal(postReport.json.artifact.roleId, 'operator');
    assert.equal(postReport.json.artifact.roleName, '运维专员');
    assert.equal(postReport.json.artifact.roomKind, 'assistant');
    assert.ok(postReport.json.artifact.expiresAt);
    assert.equal(postReport.json.artifact.daysRemaining, 30);
    assert.equal(postReport.json.artifact.isExpired, false);

    const uploadRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/upload',
      headers: authHeaders,
      body: {
        roomId: DEFAULT_ROOM_ID,
        filename: 'rack-photo.png',
        mimeType: 'image/png',
        dataBase64: VALID_PNG_BUFFER.toString('base64'),
      },
    });
    assert.equal(uploadRes.status, 201);
    assert.equal(uploadRes.json.artifact.roleId, '');
    assert.equal(uploadRes.json.artifact.roleName, '用户上传');
    assert.match(uploadRes.json.artifact.storagePath, /^uploads\/家庭网络中枢协作室-[0-9a-f]{6}\/\d{4}-\d{2}-\d{2}\/.+\.png$/);

    // 5) GET /api/agent-chat/artifacts filtering & enriched fields + stats
    const allRes = await sendHttp(port, {
      path: '/api/agent-chat/artifacts',
      headers: authHeaders,
    });
    assert.equal(allRes.status, 200);
    assert.equal(allRes.json.artifacts.length, 3);
    assert.equal(allRes.json.stats.total, 3);
    assert.equal(allRes.json.stats.pinnedCount, 1);
    assert.equal(allRes.json.stats.byCategory.html, 1);
    assert.equal(allRes.json.stats.byCategory.report, 1);
    assert.equal(allRes.json.stats.byCategory.image, 1);
    assert.equal(allRes.json.stats.byCategory.code, 0);
    assert.equal(allRes.json.stats.byCategory.config, 0);
    assert.equal(allRes.json.stats.byCategory.file, 0);
    assert.ok(allRes.json.stats.totalBytes > 0);
    assert.ok(allRes.json.stats.byRole.some((r) => r.roleId === 'developer' && r.count === 1));
    assert.ok(allRes.json.stats.byRole.some((r) => r.roleId === 'operator' && r.count === 1));
    assert.ok(allRes.json.stats.byRole.some((r) => r.roleId === '' && r.roleName === '用户上传' && r.count === 1));
    assert.ok(allRes.json.stats.byRoom.some((r) => r.roomId === ASSISTANT_ROOM_ID && r.roomKind === 'assistant'));
    assert.ok(allRes.json.stats.byRoom.some((r) => r.roomId === DEFAULT_ROOM_ID && r.roomKind === 'channel'));
    assert.equal(allRes.json.rules.retentionDays, 30);
    assert.equal(allRes.json.rules.defaultLocalRoot, path.resolve(mountedRoot));

    // Check enrichment on HTML artifact (both list & detail)
    const htmlFromList = allRes.json.artifacts.find((a) => a.id === htmlArtId);
    assert.equal(htmlFromList.roleId, 'developer');
    assert.equal(htmlFromList.roleName, '开发员');
    assert.equal(htmlFromList.roleAvatar, 'developer');
    assert.equal(htmlFromList.roleTone, 'blue');
    assert.equal(htmlFromList.roomKind, 'channel');
    assert.equal(htmlFromList.messageId, msgId);
    assert.equal(htmlFromList.messageExists, true);
    assert.ok(htmlFromList.messagePreview.includes('家庭网络交互看板说明'));
    assert.equal(htmlFromList.messageCreatedAt, msgTs);

    const htmlDetail = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${htmlArtId}`,
      headers: authHeaders,
    });
    assert.equal(htmlDetail.status, 200);
    assert.equal(htmlDetail.json.artifact.roleAvatar, 'developer');
    assert.equal(htmlDetail.json.artifact.roomKind, 'channel');
    assert.equal(htmlDetail.json.artifact.messageExists, true);
    assert.ok(htmlDetail.json.artifact.messagePreview.includes('家庭网络交互看板说明'));
    assert.ok(htmlDetail.json.textContent.includes('<title>网络拓扑监控台</title>'));

    // Filter by roleId=developer
    const byDev = await sendHttp(port, {
      path: '/api/agent-chat/artifacts?roleId=developer',
      headers: authHeaders,
    });
    assert.equal(byDev.status, 200);
    assert.equal(byDev.json.artifacts.length, 1);
    assert.equal(byDev.json.artifacts[0].id, htmlArtId);

    // Filter by category=html
    const byHtml = await sendHttp(port, {
      path: '/api/agent-chat/artifacts?category=html',
      headers: authHeaders,
    });
    assert.equal(byHtml.status, 200);
    assert.equal(byHtml.json.artifacts.length, 1);
    assert.equal(byHtml.json.artifacts[0].id, htmlArtId);
  } finally {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountedRoot, { recursive: true, force: true });
  }
});

// =============================================================================
// 3. 30-Day Retention Cleanup Engine: preview, run (file_and_record), pinned protection,
//    empty parent dir pruning, and file_only mode
// =============================================================================

test('agent-artifacts retention cleanup: preview, file_and_record + parent dir prune, pinned protection & file_only mode', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-ret-data-'));
  const app = createTestApp(dataDir);
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    const createArt = async ({ roleId, title, content, pinned = false, ageDays = 0 }) => {
      const res = await sendHttp(port, {
        method: 'POST',
        path: '/api/agent-chat/artifacts',
        headers: authHeaders,
        body: {
          roomId: DEFAULT_ROOM_ID,
          roleId,
          category: 'report',
          title,
          filename: `${title}.md`,
          content,
          pinned,
        },
      });
      assert.equal(res.status, 201);
      const art = res.json.artifact;
      if (ageDays > 0) {
        const oldIso = new Date(Date.now() - ageDays * 86_400_000).toISOString();
        app.db.db
          .prepare('UPDATE agent_chat_artifacts SET created_at = ?, updated_at = ? WHERE id = ?')
          .run(oldIso, oldIso, art.id);
      }
      return art;
    };

    // 1) Seed 3 artifacts:
    //    - A: 45 days old, unpinned (role: reviewer) -> should be cleaned & its parent dirs pruned
    //    - B: 45 days old, pinned   (role: developer) -> MUST be protected when protectPinned=true
    //    - C: 10 days old, unpinned (role: operator)  -> MUST be kept
    const artOldUnpinned = await createArt({
      roleId: 'reviewer',
      title: '过期未置顶报告',
      content: '# 过期报告\n45天前的测试内容',
      pinned: false,
      ageDays: 45,
    });
    const artOldPinned = await createArt({
      roleId: 'developer',
      title: '过期但已置顶报告',
      content: '# 置顶保护报告\n45天前但受保护',
      pinned: true,
      ageDays: 45,
    });
    const artRecent = await createArt({
      roleId: 'operator',
      title: '近期有效报告',
      content: '# 近期报告\n仅10天前',
      pinned: false,
      ageDays: 10,
    });

    assert.equal(fs.existsSync(artOldUnpinned.absolutePath), true);
    assert.equal(fs.existsSync(artOldPinned.absolutePath), true);
    assert.equal(fs.existsSync(artRecent.absolutePath), true);

    // Verify stats reflect expiredCount=1 and expiringSoonCount=1 (pinned is exempt, 10d has 20d remaining)
    const listBefore = await sendHttp(port, {
      path: '/api/agent-chat/artifacts',
      headers: authHeaders,
    });
    assert.equal(listBefore.status, 200);
    assert.equal(listBefore.json.stats.expiredCount, 1);
    assert.equal(listBefore.json.stats.expiringSoonCount, 1);

    // 2) Preview cleanup (default 30d, protectPinned=true) -> only artOldUnpinned!
    const previewRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/cleanup/preview',
      headers: authHeaders,
      body: { retentionDays: 30, protectPinned: true, deleteMode: 'file_and_record' },
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.json.ok, true);
    assert.equal(previewRes.json.count, 1);
    assert.equal(previewRes.json.items.length, 1);
    assert.equal(previewRes.json.items[0].id, artOldUnpinned.id);
    assert.ok(previewRes.json.items[0].ageDays >= 44);
    assert.equal(previewRes.json.totalBytes, artOldUnpinned.sizeBytes);

    // 3) Dry run does NOT delete anything
    const dryRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/cleanup/run',
      headers: authHeaders,
      body: { retentionDays: 30, protectPinned: true, deleteMode: 'file_and_record', dryRun: true },
    });
    assert.equal(dryRes.status, 200);
    assert.equal(dryRes.json.dryRun, true);
    assert.equal(dryRes.json.deletedCount, 0);
    assert.equal(fs.existsSync(artOldUnpinned.absolutePath), true);

    // 4) Run cleanup in file_and_record mode
    const oldParentDir = path.dirname(artOldUnpinned.absolutePath);
    const oldRoleDir = path.dirname(path.dirname(oldParentDir)); // <root>/自动审核员
    const runRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/cleanup/run',
      headers: authHeaders,
      body: { retentionDays: 30, protectPinned: true, deleteMode: 'file_and_record' },
    });
    assert.equal(runRes.status, 200);
    assert.equal(runRes.json.ok, true);
    assert.equal(runRes.json.deletedCount, 1);
    assert.equal(runRes.json.freedBytes, artOldUnpinned.sizeBytes);
    assert.deepEqual(runRes.json.errors, []);
    assert.ok(runRes.json.lastRunAt);
    assert.equal(runRes.json.summary.mode, 'file_and_record');

    // Disk file AND empty parent subdirs pruned; artifacts root preserved!
    assert.equal(fs.existsSync(artOldUnpinned.absolutePath), false);
    assert.equal(fs.existsSync(oldParentDir), false);
    assert.equal(fs.existsSync(oldRoleDir), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'artifacts')), true);

    // DB row removed for old unpinned; pinned & recent preserved!
    const getDeleted = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${artOldUnpinned.id}`,
      headers: authHeaders,
    });
    assert.equal(getDeleted.status, 404);

    assert.equal(fs.existsSync(artOldPinned.absolutePath), true);
    assert.equal(fs.existsSync(artRecent.absolutePath), true);

    const rulesAfterRun = await sendHttp(port, {
      path: '/api/agent-chat/artifact-rules',
      headers: authHeaders,
    });
    assert.equal(rulesAfterRun.status, 200);
    assert.equal(rulesAfterRun.json.rules.retentionLastRunAt, runRes.json.lastRunAt);
    assert.equal(rulesAfterRun.json.rules.retentionLastSummary.deletedCount, 1);

    // 5) Test file_only mode on a 40-day-old unpinned artifact
    const artFileOnly = await createArt({
      roleId: 'chief',
      title: '仅清文件归档记录',
      content: '# 仅清理磁盘文件测试\n数据库元数据需保留',
      pinned: false,
      ageDays: 40,
    });
    assert.equal(fs.existsSync(artFileOnly.absolutePath), true);

    const runFileOnly = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/cleanup/run',
      headers: authHeaders,
      body: { retentionDays: 30, protectPinned: true, deleteMode: 'file_only' },
    });
    assert.equal(runFileOnly.status, 200);
    assert.equal(runFileOnly.json.deletedCount, 1);
    assert.equal(runFileOnly.json.summary.mode, 'file_only');

    // Disk file deleted, DB row preserved with cleared storage fields & cleanup summary tag
    assert.equal(fs.existsSync(artFileOnly.absolutePath), false);
    const afterFileOnly = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${artFileOnly.id}`,
      headers: authHeaders,
    });
    assert.equal(afterFileOnly.status, 200);
    assert.equal(afterFileOnly.json.artifact.storagePath, '');
    assert.equal(afterFileOnly.json.artifact.absolutePath, '');
    assert.equal(afterFileOnly.json.artifact.sizeBytes, 0);
    assert.equal(afterFileOnly.json.artifact.summary, '[已按清理规则清理磁盘文件]');

    // Subsequent preview in file_only mode should NOT re-select already cleaned row
    const previewAgain = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/cleanup/preview',
      headers: authHeaders,
      body: { retentionDays: 30, protectPinned: true, deleteMode: 'file_only' },
    });
    assert.equal(previewAgain.status, 200);
    assert.equal(previewAgain.json.count, 0);
  } finally {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// =============================================================================
// 4. Unit tests: mini-zip.mjs UTF-8 ZIP builder & parser (CRC32, STORE, DEFLATE, CJK, dedup)
// =============================================================================

test('mini-zip unit: IEEE CRC32, CJK UTF-8 flag 0x0800, PNG binary, STORE vs DEFLATE & dedup', () => {
  // Standard IEEE 802.3 CRC-32 test vector
  assert.equal(crc32(Buffer.from('123456789', 'ascii')), 0xcbf43926);

  const cjkMdContent = Buffer.from(
    '# 核心交互特性\n\n支持批量打包下载、UTF-8 中文文件名零乱码、目录树筛选与沙盒 HTML 预览。\n',
    'utf8'
  );
  const smallContent = Buffer.from('tiny<64B', 'utf8');
  const largeCompressible = Buffer.from('HomeNet-Hub-Artifacts-Batch-Zip-Line-重复内容用于验证DEFLATE压缩率\n'.repeat(80), 'utf8');
  const fixedMtime = new Date(2026, 11, 6, 14, 30, 20);

  const zipBuf = buildZipBuffer([
    { name: '开发员/2026-12-06/核心交互特性.md', data: cjkMdContent, mtime: fixedMtime },
    { name: 'uploads/2026-12-06/拓扑截图.png', data: VALID_PNG_BUFFER, mtime: fixedMtime },
    { name: '/leading/small.txt', data: smallContent, mtime: fixedMtime },
    { name: 'logs\\2026-12-06\\large-report.log', data: largeCompressible, mtime: fixedMtime },
    { name: '../../escape/../dup/report.md', data: 'first', mtime: fixedMtime },
    { name: 'escape/dup/report.md', data: 'second', mtime: fixedMtime },
    { name: 'escape/dup/report.md', data: 'third', mtime: fixedMtime },
  ]);

  // Verify ZIP magic bytes
  assert.equal(zipBuf.readUInt32LE(0), 0x04034b50);

  const parsed = parseZipEntries(zipBuf);
  assert.equal(parsed.length, 7);

  // 1) CJK UTF-8 entry
  assert.equal(parsed[0].name, '开发员/2026-12-06/核心交互特性.md');
  assert.equal((parsed[0].flags & 0x0800) !== 0, true);
  assert.equal(parsed[0].data.equals(cjkMdContent), true);

  // 2) Binary PNG entry
  assert.equal(parsed[1].name, 'uploads/2026-12-06/拓扑截图.png');
  assert.equal(parsed[1].data.equals(VALID_PNG_BUFFER), true);
  assert.equal(parsed[1].crc32, crc32(VALID_PNG_BUFFER));

  // 3) Small (< 64B) uses STORE (method 0) and stripped leading slash
  assert.equal(parsed[2].name, 'leading/small.txt');
  assert.equal(parsed[2].method, 0);
  assert.equal(parsed[2].data.equals(smallContent), true);

  // 4) Large compressible uses DEFLATE (method 8) and shrinks size
  assert.equal(parsed[3].name, 'logs/2026-12-06/large-report.log');
  assert.equal(parsed[3].method, 8);
  assert.ok(parsed[3].compressedSize < parsed[3].uncompressedSize);
  assert.equal(parsed[3].data.equals(largeCompressible), true);

  // 5-7) Path traversal stripped + duplicate names deduplicated cleanly before extension
  assert.equal(parsed[4].name, 'escape/dup/report.md');
  assert.equal(parsed[4].data.toString('utf8'), 'first');
  assert.equal(parsed[5].name, 'escape/dup/report-2.md');
  assert.equal(parsed[5].data.toString('utf8'), 'second');
  assert.equal(parsed[6].name, 'escape/dup/report-3.md');
  assert.equal(parsed[6].data.toString('utf8'), 'third');
});

// =============================================================================
// 5. Batch Explorer APIs: batch-download (ZIP), batch-pin, batch-delete,
//    scopeType, dateFolder, storageDisplayPath & inline sandboxed HTML serving
// =============================================================================

test('agent-artifacts batch APIs: batch-download ZIP, batch-pin, batch-delete, scopeType/dateFolder/displayPath & inline HTML', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-batch-data-'));
  const mountedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-batch-root-'));
  const displayPath = '\\\\fnOS\\vol1\\kuro-artifacts';

  const cfgCheck = loadConfig({
    skipDotEnv: true,
    AGENT_ARTIFACTS_ROOT: mountedRoot,
    AGENT_ARTIFACTS_DISPLAY_PATH: displayPath,
  });
  assert.equal(cfgCheck.agentArtifactsDisplayPath, displayPath);

  const app = createTestApp(dataDir, {
    AGENT_ARTIFACTS_ROOT: mountedRoot,
    AGENT_ARTIFACTS_DISPLAY_PATH: displayPath,
  });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // 1) storageDisplayPath exposed on GET/PUT /artifact-rules
    const rulesGet = await sendHttp(port, {
      path: '/api/agent-chat/artifact-rules',
      headers: authHeaders,
    });
    assert.equal(rulesGet.status, 200);
    assert.equal(rulesGet.json.storageDisplayPath, displayPath);
    assert.equal(rulesGet.json.rules.storageDisplayPath, displayPath);

    const rulesPut = await sendHttp(port, {
      method: 'PUT',
      path: '/api/agent-chat/artifact-rules',
      headers: authHeaders,
      body: { retentionDays: 30 },
    });
    assert.equal(rulesPut.status, 200);
    assert.equal(rulesPut.json.storageDisplayPath, displayPath);
    assert.equal(rulesPut.json.rules.storageDisplayPath, displayPath);

    // 2) Create diverse artifacts:
    //    - HTML artifact in channel room (DEFAULT_ROOM_ID -> scopeType='channel')
    //    - Markdown report in assistant room (ASSISTANT_ROOM_ID -> scopeType='role')
    //    - Uploaded PNG image in channel room
    //    - DB-content fallback artifact (disk file removed, storage_path cleared -> tests fallback path & DB content)
    const htmlBody = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>沙盒预览测试</title></head><body><h1>Kuro HTML</h1></body></html>';
    const resHtml = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts',
      headers: authHeaders,
      body: {
        roomId: DEFAULT_ROOM_ID,
        roleId: 'developer',
        category: 'html',
        title: '核心交互特性页面',
        filename: '核心交互特性页面.html',
        content: htmlBody,
      },
    });
    assert.equal(resHtml.status, 201);
    const artHtml = resHtml.json.artifact;
    assert.equal(artHtml.scopeType, 'channel');
    assert.match(artHtml.dateFolder, /^20\d{2}-\d{2}-\d{2}$/);

    const mdBody = '# 小黑巡检总结\n\n所有节点均在线，网络延迟正常。'.repeat(6);
    const resMd = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts',
      headers: authHeaders,
      body: {
        roomId: ASSISTANT_ROOM_ID,
        roleId: 'operator',
        category: 'report',
        title: '运维巡检总结',
        filename: '运维巡检总结.md',
        content: mdBody,
      },
    });
    assert.equal(resMd.status, 201);
    const artMd = resMd.json.artifact;
    assert.equal(artMd.scopeType, 'role');
    assert.match(artMd.dateFolder, /^20\d{2}-\d{2}-\d{2}$/);

    const resImg = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/upload',
      headers: authHeaders,
      body: {
        roomId: ASSISTANT_ROOM_ID,
        filename: '节点截图.png',
        mimeType: 'image/png',
        dataBase64: VALID_PNG_BUFFER.toString('base64'),
      },
    });
    assert.equal(resImg.status, 201);
    const artImg = resImg.json.artifact;
    assert.equal(artImg.scopeType, 'role');

    const fallbackContent = '# 数据库回退内容\n磁盘文件已清除但正文仍可打包下载。';
    const resFallback = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts',
      headers: authHeaders,
      body: {
        roomId: DEFAULT_ROOM_ID,
        roleId: 'reviewer',
        category: 'report',
        title: '回退测试报告',
        filename: '回退测试报告.md',
        content: fallbackContent,
      },
    });
    assert.equal(resFallback.status, 201);
    const artFallback = resFallback.json.artifact;
    // Remove physical file & clear storage_path so batch-download exercises fallback path + DB content
    fs.unlinkSync(artFallback.absolutePath);
    app.db.db
      .prepare("UPDATE agent_chat_artifacts SET storage_path = '', absolute_path = '', created_at = '2026-11-20T10:00:00.000Z' WHERE id = ?")
      .run(artFallback.id);

    // Verify GET /artifacts & GET /artifacts/:id expose scopeType, dateFolder, rules.storageDisplayPath
    const listRes = await sendHttp(port, {
      path: '/api/agent-chat/artifacts',
      headers: authHeaders,
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.rules.storageDisplayPath, displayPath);
    const listedFallback = listRes.json.artifacts.find((a) => a.id === artFallback.id);
    assert.equal(listedFallback.dateFolder, '2026-11-20');
    assert.equal(listedFallback.scopeType, 'channel');

    const detailHtml = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${artHtml.id}`,
      headers: authHeaders,
    });
    assert.equal(detailHtml.status, 200);
    assert.equal(detailHtml.json.artifact.scopeType, 'channel');
    assert.match(detailHtml.json.artifact.dateFolder, /^20\d{2}-\d{2}-\d{2}$/);

    // 3) Inline HTML serving vs ?download=1
    const inlineHtmlRes = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${artHtml.id}/content`,
      headers: authHeaders,
    });
    assert.equal(inlineHtmlRes.status, 200);
    assert.equal(inlineHtmlRes.headers['content-type'], 'text/html; charset=utf-8');
    assert.match(inlineHtmlRes.headers['content-disposition'], /^inline;/);
    assert.equal(
      inlineHtmlRes.headers['content-security-policy'],
      'sandbox allow-scripts allow-forms allow-modals allow-popups'
    );
    assert.equal(inlineHtmlRes.text, htmlBody);

    const dlHtmlRes = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${artHtml.id}/content?download=1`,
      headers: authHeaders,
    });
    assert.equal(dlHtmlRes.status, 200);
    assert.match(dlHtmlRes.headers['content-disposition'], /^attachment;/);
    assert.equal(dlHtmlRes.headers['content-security-policy'], undefined);
    assert.equal(dlHtmlRes.text, htmlBody);

    // 4) POST /api/agent-chat/artifacts/batch-download validation & ZIP verification
    const badDlEmpty = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/batch-download',
      headers: authHeaders,
      body: { ids: [] },
    });
    assert.equal(badDlEmpty.status, 400);

    const badDlTooMany = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/batch-download',
      headers: authHeaders,
      body: { ids: Array.from({ length: 201 }, (_, i) => `id-${i}`) },
    });
    assert.equal(badDlTooMany.status, 400);

    const batchDl = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/batch-download',
      headers: authHeaders,
      body: {
        ids: [artHtml.id, artMd.id, artImg.id, artFallback.id],
        archiveName: '开发员批量产物',
      },
    });
    assert.equal(batchDl.status, 200);
    assert.equal(batchDl.headers['content-type'], 'application/zip');
    assert.equal(batchDl.headers['x-content-type-options'], 'nosniff');
    assert.equal(batchDl.headers['x-archive-count'], '4');
    assert.match(batchDl.headers['content-disposition'], /^attachment; filename="kuro-artifacts\.zip"; filename\*=UTF-8''/);

    const zipEntries = parseZipEntries(batchDl.buffer);
    assert.equal(zipEntries.length, 4);
    assert.equal(zipEntries[0].name, artHtml.storagePath);
    assert.equal(zipEntries[0].data.toString('utf8'), htmlBody);
    assert.equal((zipEntries[0].flags & 0x0800) !== 0, true);

    assert.equal(zipEntries[1].name, artMd.storagePath);
    assert.equal(zipEntries[1].data.toString('utf8'), mdBody);

    assert.equal(zipEntries[2].name, artImg.storagePath);
    assert.equal(zipEntries[2].data.equals(VALID_PNG_BUFFER), true);

    // Fallback entry used `${roleName}/${dateFolder}/${filename}` and DB content
    assert.equal(zipEntries[3].name, '自动审核员/2026-11-20/回退测试报告.md');
    assert.equal(zipEntries[3].data.toString('utf8'), fallbackContent);

    // 5) POST /api/agent-chat/artifacts/batch-pin
    const badPin = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/batch-pin',
      headers: authHeaders,
      body: { ids: [artHtml.id] },
    });
    assert.equal(badPin.status, 400);

    const pinRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/batch-pin',
      headers: authHeaders,
      body: { ids: [artHtml.id, artMd.id], pinned: true },
    });
    assert.equal(pinRes.status, 200);
    assert.equal(pinRes.json.ok, true);
    assert.equal(pinRes.json.updatedCount, 2);
    assert.equal(pinRes.json.pinned, true);

    const afterPinList = await sendHttp(port, {
      path: '/api/agent-chat/artifacts?pinned=true',
      headers: authHeaders,
    });
    assert.equal(afterPinList.status, 200);
    assert.equal(afterPinList.json.artifacts.length, 2);

    const unpinRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/batch-pin',
      headers: authHeaders,
      body: { ids: [artHtml.id, artMd.id], pinned: false },
    });
    assert.equal(unpinRes.status, 200);
    assert.equal(unpinRes.json.updatedCount, 2);
    assert.equal(unpinRes.json.pinned, false);

    // 6) POST /api/agent-chat/artifacts/batch-delete (removes files & prunes empty dirs; keepFile keeps disk file)
    const htmlParentDir = path.dirname(artHtml.absolutePath);
    const mdParentDir = path.dirname(artMd.absolutePath);
    assert.equal(fs.existsSync(artHtml.absolutePath), true);
    assert.equal(fs.existsSync(artMd.absolutePath), true);
    assert.equal(fs.existsSync(artImg.absolutePath), true);

    const delRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/batch-delete',
      headers: authHeaders,
      body: { ids: [artHtml.id, artMd.id] },
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.ok, true);
    assert.equal(delRes.json.deletedCount, 2);
    assert.equal(delRes.json.freedBytes, artHtml.sizeBytes + artMd.sizeBytes);
    assert.deepEqual(delRes.json.errors, []);

    assert.equal(fs.existsSync(artHtml.absolutePath), false);
    assert.equal(fs.existsSync(htmlParentDir), false);
    assert.equal(fs.existsSync(artMd.absolutePath), false);
    assert.equal(fs.existsSync(mdParentDir), false);
    assert.equal(fs.existsSync(mountedRoot), true);

    // Batch delete with keepFile=true preserves physical file on disk
    const delKeepRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/batch-delete',
      headers: authHeaders,
      body: { ids: [artImg.id], keepFile: true },
    });
    assert.equal(delKeepRes.status, 200);
    assert.equal(delKeepRes.json.deletedCount, 1);
    assert.equal(delKeepRes.json.freedBytes, 0);
    assert.equal(fs.existsSync(artImg.absolutePath), true);

    const remainingList = await sendHttp(port, {
      path: '/api/agent-chat/artifacts',
      headers: authHeaders,
    });
    assert.equal(remainingList.status, 200);
    assert.equal(remainingList.json.artifacts.length, 1);
    assert.equal(remainingList.json.artifacts[0].id, artFallback.id);
  } finally {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountedRoot, { recursive: true, force: true });
  }
});
