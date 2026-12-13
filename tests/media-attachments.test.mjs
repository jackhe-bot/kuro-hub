import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/index.mjs';
import {
  MAX_MEDIA_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  VALID_ARTIFACT_CATEGORIES,
  inferArtifactCategory,
  inferMimeFromExt,
} from '../server/lib/artifact-storage.mjs';
import {
  DEFAULT_ROOM_ID,
  assembleRoomContext,
  extractAndIngestLocalMediaFromReply,
  parseHostMediaMap,
} from '../server/routes/agent-chat.mjs';

// Valid 1x1 transparent PNG
const VALID_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

// Sample MP4-like & MP3-like binary buffers (64 bytes each for exact Range slicing assertions)
const SAMPLE_MP4_BUFFER = Buffer.from(
  '00000018667479706d703432000000006d70343269736f6d' + '0123456789abcdef'.repeat(5),
  'hex'
);
const SAMPLE_MP3_BUFFER = Buffer.from(
  '49443303000000000021' + 'fffb906400000000'.repeat(6),
  'hex'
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

// =============================================================================
// 1. Unit tests: video/audio MIME, category inference, limits & host media map
// =============================================================================

test('artifact-storage unit: video/audio categories, MIME inference, MAX_MEDIA_UPLOAD_BYTES & parseHostMediaMap', () => {
  assert.equal(VALID_ARTIFACT_CATEGORIES.has('video'), true);
  assert.equal(VALID_ARTIFACT_CATEGORIES.has('audio'), true);
  assert.equal(MAX_UPLOAD_BYTES, 12 * 1024 * 1024);
  assert.equal(MAX_MEDIA_UPLOAD_BYTES, 48 * 1024 * 1024);

  // Video MIME & category
  assert.equal(inferMimeFromExt('mp4'), 'video/mp4');
  assert.equal(inferMimeFromExt('webm'), 'video/webm');
  assert.equal(inferMimeFromExt('mov'), 'video/quicktime');
  assert.equal(inferMimeFromExt('m4v'), 'video/x-m4v');
  assert.equal(inferMimeFromExt('mkv'), 'video/x-matroska');

  assert.equal(inferArtifactCategory({ ext: 'mp4' }), 'video');
  assert.equal(inferArtifactCategory({ ext: 'webm' }), 'video');
  assert.equal(inferArtifactCategory({ ext: 'mov' }), 'video');
  assert.equal(inferArtifactCategory({ mimeType: 'video/mp4', ext: 'bin' }), 'video');

  // Audio MIME & category
  assert.equal(inferMimeFromExt('mp3'), 'audio/mpeg');
  assert.equal(inferMimeFromExt('wav'), 'audio/wav');
  assert.equal(inferMimeFromExt('ogg'), 'audio/ogg');
  assert.equal(inferMimeFromExt('m4a'), 'audio/mp4');
  assert.equal(inferMimeFromExt('flac'), 'audio/flac');
  assert.equal(inferMimeFromExt('aac'), 'audio/aac');

  assert.equal(inferArtifactCategory({ ext: 'mp3' }), 'audio');
  assert.equal(inferArtifactCategory({ ext: 'wav' }), 'audio');
  assert.equal(inferArtifactCategory({ ext: 'ogg' }), 'audio');
  assert.equal(inferArtifactCategory({ ext: 'm4a' }), 'audio');
  assert.equal(inferArtifactCategory({ mimeType: 'audio/mpeg', ext: 'bin' }), 'audio');

  // Default host media map when unset/empty
  const defaultMap = parseHostMediaMap('');
  assert.equal(defaultMap.length, 2);
  assert.equal(defaultMap[0].hostPrefix, '/var/lib/dsh-agy/workspace');
  assert.equal(defaultMap[0].localRoot, '/host-workspaces/dsh-agy');
  assert.equal(defaultMap[1].hostPrefix, '/tmp');
  assert.equal(defaultMap[1].localRoot, '/host-workspaces/tmp');

  // Custom host media map sorted by prefix specificity (supports Windows paths)
  const customMap = parseHostMediaMap('/tmp=C:\\temp\\hub-tmp, /var/lib/dsh-agy/workspace=C:\\temp\\dsh-ws');
  assert.equal(customMap.length, 2);
  assert.equal(customMap[0].hostPrefix, '/var/lib/dsh-agy/workspace');
  assert.equal(customMap[0].localRoot, 'C:\\temp\\dsh-ws');
  assert.equal(customMap[1].hostPrefix, '/tmp');
  assert.equal(customMap[1].localRoot, 'C:\\temp\\hub-tmp');

  // System prompt manifest includes workspace media guidance
  const assembled = assembleRoomContext({
    room: { id: DEFAULT_ROOM_ID, name: '电视调试', defaultRoleId: 'operator', contextBudgetTokens: 12000 },
    messages: [],
    roles: [{ id: 'operator', name: '运维员', title: '系统运维' }],
    targetRoleId: 'operator',
    currentQuery: '帮我截一张电视画面',
  });
  assert.ok(assembled.promptContext.includes('/var/lib/dsh-agy/workspace/'));
  assert.ok(assembled.promptContext.includes('Kuro Hub 会自动入库'));
});

// =============================================================================
// 2. Local media extraction, rewriting, deduplication & security boundaries
// =============================================================================

test('extractAndIngestLocalMediaFromReply: ingests PNG/MP4/MP3, rewrites markdown links, dedupes & blocks escapes', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-media-db-'));
  const hostWsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-media-ws-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-media-outside-'));
  const app = createTestApp(dataDir);
  await app.start();
  const prevMapEnv = process.env.AGENT_HOST_MEDIA_MAP;

  try {
    // Prepare mapped workspace media files
    const tvDir = path.join(hostWsDir, 'tv');
    fs.mkdirSync(tvDir, { recursive: true });
    fs.writeFileSync(path.join(tvDir, 'cur.png'), VALID_PNG_BUFFER);
    fs.writeFileSync(path.join(tvDir, 'demo.mp4'), SAMPLE_MP4_BUFFER);
    fs.writeFileSync(path.join(tvDir, 'voice.mp3'), SAMPLE_MP3_BUFFER);
    // Disallowed non-media files & spoofed image
    fs.writeFileSync(path.join(tvDir, 'notes.txt'), 'secret text');
    fs.writeFileSync(path.join(tvDir, 'run.sh'), '#!/bin/sh\necho hi');
    fs.writeFileSync(path.join(tvDir, 'private.key'), '-----BEGIN KEY-----');
    fs.writeFileSync(path.join(tvDir, 'spoof.png'), Buffer.from('not a png at all', 'utf8'));
    // Outside file for traversal / symlink escape tests
    const outsidePng = path.join(outsideDir, 'secret.png');
    fs.writeFileSync(outsidePng, VALID_PNG_BUFFER);

    let symlinkCreated = false;
    const symlinkPath = path.join(tvDir, 'escape-link.png');
    try {
      fs.symlinkSync(outsidePng, symlinkPath, 'file');
      symlinkCreated = true;
    } catch {
      // Non-elevated Windows environments may forbid file symlinks
    }
    let dirEscapeCreated = false;
    const escapeDirLink = path.join(tvDir, 'escape-dir');
    try {
      fs.symlinkSync(outsideDir, escapeDirLink, process.platform === 'win32' ? 'junction' : 'dir');
      dirEscapeCreated = true;
    } catch {
      // Fallback if junction/dir symlink unavailable
    }

    process.env.AGENT_HOST_MEDIA_MAP = `/var/lib/dsh-agy/workspace=${hostWsDir}`;

    const reply = [
      '电视已切换，画面与录制如下：',
      '1. 截图预览：![电视画面](file:///var/lib/dsh-agy/workspace/tv/cur.png)',
      '2. 同文件再次链接：[cur.png](/var/lib/dsh-agy/workspace/tv/cur.png)',
      '3. 演示视频：[演示视频](file:///var/lib/dsh-agy/workspace/tv/demo.mp4)',
      '4. 语音回放：`/var/lib/dsh-agy/workspace/tv/voice.mp3`',
      // Security & filter probes — MUST NOT be ingested or rewritten:
      '5. 穿越探测：[evil1](/var/lib/dsh-agy/workspace/../../etc/passwd)',
      `6. 穿越图片：[evil2](/var/lib/dsh-agy/workspace/../${path.basename(outsideDir)}/secret.png)`,
      '7. 逃逸软链：![evil3](/var/lib/dsh-agy/workspace/tv/escape-link.png)',
      '7b. 目录逃逸软链：![evil3b](/var/lib/dsh-agy/workspace/tv/escape-dir/secret.png)',
      '8. 未映射前缀：![evil4](/etc/secret.png)',
      '9. 非媒体扩展名：[notes](/var/lib/dsh-agy/workspace/tv/notes.txt) `[run](/var/lib/dsh-agy/workspace/tv/run.sh)` `/var/lib/dsh-agy/workspace/tv/private.key`',
      '10. 伪造魔数图片：![spoof](/var/lib/dsh-agy/workspace/tv/spoof.png)',
      '```markdown',
      '![代码块内忽略](/var/lib/dsh-agy/workspace/tv/cur.png)',
      '```',
    ].join('\n');

    const res = await extractAndIngestLocalMediaFromReply(app.db, {
      roomId: DEFAULT_ROOM_ID,
      messageId: 'msg-media-test-1',
      roleId: 'operator',
      roleName: '运维员',
      content: reply,
    });

    // Exactly 3 valid unique media files ingested (PNG + MP4 + MP3)
    assert.equal(res.mediaAttachments.length, 3);
    const [imgAtt, vidAtt, audAtt] = res.mediaAttachments;

    assert.equal(imgAtt.category, 'image');
    assert.equal(imgAtt.mimeType, 'image/png');
    assert.equal(imgAtt.filename, 'cur.png');
    assert.equal(imgAtt.title, '电视画面');
    assert.match(imgAtt.previewUrl, /^\/api\/agent-chat\/artifacts\/[^/]+\/content$/);

    assert.equal(vidAtt.category, 'video');
    assert.equal(vidAtt.mimeType, 'video/mp4');
    assert.equal(vidAtt.filename, 'demo.mp4');
    assert.equal(vidAtt.title, '演示视频');

    assert.equal(audAtt.category, 'audio');
    assert.equal(audAtt.mimeType, 'audio/mpeg');
    assert.equal(audAtt.filename, 'voice.mp3');
    assert.equal(audAtt.title, 'voice');

    // Rewritten markdown references must point to real artifact URLs (no file:// left for valid links)
    assert.ok(res.content.includes(`![电视画面](${imgAtt.previewUrl})`));
    assert.ok(res.content.includes(`[cur.png](${imgAtt.previewUrl})`));
    assert.ok(res.content.includes(`[演示视频](${vidAtt.previewUrl})`));
    assert.equal(res.content.includes('file:///var/lib/dsh-agy/workspace/tv/cur.png'), false);
    assert.equal(res.content.includes('file:///var/lib/dsh-agy/workspace/tv/demo.mp4'), false);

    // Blocked security probes MUST remain untouched and NOT present in DB
    assert.ok(res.content.includes('[evil1](/var/lib/dsh-agy/workspace/../../etc/passwd)'));
    assert.ok(res.content.includes('![evil4](/etc/secret.png)'));
    assert.ok(res.content.includes('[notes](/var/lib/dsh-agy/workspace/tv/notes.txt)'));
    assert.ok(res.content.includes('![spoof](/var/lib/dsh-agy/workspace/tv/spoof.png)'));
    if (symlinkCreated) {
      assert.ok(res.content.includes('![evil3](/var/lib/dsh-agy/workspace/tv/escape-link.png)'));
    }
    assert.equal(dirEscapeCreated, true, 'expected directory symlink/junction to be created for escape test');
    assert.ok(res.content.includes('![evil3b](/var/lib/dsh-agy/workspace/tv/escape-dir/secret.png)'));
    // Fenced code block remains untouched
    assert.ok(res.content.includes('![代码块内忽略](/var/lib/dsh-agy/workspace/tv/cur.png)'));

    // Re-running with the same messageId must reuse existing DB rows (zero duplicate rows!)
    const rerun = await extractAndIngestLocalMediaFromReply(app.db, {
      roomId: DEFAULT_ROOM_ID,
      messageId: 'msg-media-test-1',
      roleId: 'operator',
      roleName: '运维员',
      content: '![重跑](file:///var/lib/dsh-agy/workspace/tv/cur.png)',
    });
    assert.equal(rerun.mediaAttachments.length, 1);
    assert.equal(rerun.mediaAttachments[0].id, imgAtt.id);
    const dbCount = app.db.db
      .prepare('SELECT COUNT(*) AS cnt FROM agent_chat_artifacts WHERE message_id = ?')
      .get('msg-media-test-1')?.cnt;
    assert.equal(dbCount, 3);
  } finally {
    if (prevMapEnv === undefined) {
      delete process.env.AGENT_HOST_MEDIA_MAP;
    } else {
      process.env.AGENT_HOST_MEDIA_MAP = prevMapEnv;
    }
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(hostWsDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

// =============================================================================
// 3. HTTP Range (206 Partial Content / 416) & video/audio upload endpoint
// =============================================================================

test('HTTP GET /api/agent-chat/artifacts/:id/content supports Accept-Ranges, 206 Partial Content & 416', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-media-range-'));
  const app = createTestApp(dir);
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // Upload MP4 via /api/agent-chat/artifacts/upload
    const upVid = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/upload',
      headers: authHeaders,
      body: {
        roomId: DEFAULT_ROOM_ID,
        filename: 'tv-clip.mp4',
        mimeType: 'video/mp4',
        dataBase64: SAMPLE_MP4_BUFFER.toString('base64'),
      },
    });
    assert.equal(upVid.status, 201);
    const vidArt = upVid.json.artifact;
    assert.equal(vidArt.category, 'video');
    assert.equal(vidArt.mimeType, 'video/mp4');
    const total = SAMPLE_MP4_BUFFER.length;

    // 1) Normal GET -> 200 OK with Accept-Ranges: bytes
    const fullRes = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${vidArt.id}/content`,
      headers: authHeaders,
    });
    assert.equal(fullRes.status, 200);
    assert.equal(fullRes.headers['accept-ranges'], 'bytes');
    assert.equal(fullRes.headers['content-type'], 'video/mp4');
    assert.equal(Number(fullRes.headers['content-length']), total);
    assert.deepEqual(fullRes.buffer, SAMPLE_MP4_BUFFER);

    // 2) Range: bytes=0-15 -> 206 Partial Content
    const r1 = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${vidArt.id}/content`,
      headers: { ...authHeaders, Range: 'bytes=0-15' },
    });
    assert.equal(r1.status, 206);
    assert.equal(r1.headers['accept-ranges'], 'bytes');
    assert.equal(r1.headers['content-range'], `bytes 0-15/${total}`);
    assert.equal(Number(r1.headers['content-length']), 16);
    assert.deepEqual(r1.buffer, SAMPLE_MP4_BUFFER.subarray(0, 16));

    // 3) Range: bytes=10- -> 206 Partial Content to EOF
    const r2 = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${vidArt.id}/content`,
      headers: { ...authHeaders, Range: 'bytes=10-' },
    });
    assert.equal(r2.status, 206);
    assert.equal(r2.headers['content-range'], `bytes 10-${total - 1}/${total}`);
    assert.equal(Number(r2.headers['content-length']), total - 10);
    assert.deepEqual(r2.buffer, SAMPLE_MP4_BUFFER.subarray(10));

    // 4) Suffix Range: bytes=-8 -> last 8 bytes
    const r3 = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${vidArt.id}/content`,
      headers: { ...authHeaders, Range: 'bytes=-8' },
    });
    assert.equal(r3.status, 206);
    assert.equal(r3.headers['content-range'], `bytes ${total - 8}-${total - 1}/${total}`);
    assert.equal(Number(r3.headers['content-length']), 8);
    assert.deepEqual(r3.buffer, SAMPLE_MP4_BUFFER.subarray(total - 8));

    // 5) Out-of-range -> 416 Range Not Satisfiable
    const r4 = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${vidArt.id}/content`,
      headers: { ...authHeaders, Range: `bytes=${total + 50}-${total + 100}` },
    });
    assert.equal(r4.status, 416);
    assert.equal(r4.headers['content-range'], `bytes */${total}`);

    // 6) Inverted range -> 416
    const r5 = await sendHttp(port, {
      path: `/api/agent-chat/artifacts/${vidArt.id}/content`,
      headers: { ...authHeaders, Range: 'bytes=20-5' },
    });
    assert.equal(r5.status, 416);
    assert.equal(r5.headers['content-range'], `bytes */${total}`);

    // 7) Upload MP3 audio and verify category filter ?category=audio
    const upAud = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/artifacts/upload',
      headers: authHeaders,
      body: {
        roomId: DEFAULT_ROOM_ID,
        filename: 'notice.mp3',
        mimeType: 'audio/mpeg',
        dataBase64: SAMPLE_MP3_BUFFER.toString('base64'),
      },
    });
    assert.equal(upAud.status, 201);
    assert.equal(upAud.json.artifact.category, 'audio');

    const listAud = await sendHttp(port, {
      path: '/api/agent-chat/artifacts?category=audio',
      headers: authHeaders,
    });
    assert.equal(listAud.status, 200);
    assert.ok(listAud.json.artifacts.some((a) => a.id === upAud.json.artifact.id));
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
