import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { createApp } from '../server/index.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_PNG_BUF = Buffer.from(TINY_PNG_B64, 'base64');

function sendHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Connection: 'close', ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      if (typeof body === 'string' || Buffer.isBuffer(body)) {
        payload = body;
      } else {
        payload = JSON.stringify(body);
        if (!reqHeaders['Content-Type']) {
          reqHeaders['Content-Type'] = 'application/json';
        }
      }
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // non-JSON response
          }
          resolve({ status: res.statusCode, headers: res.headers, buf, text, json });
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
  const setCookies = Array.isArray(res.headers['set-cookie'])
    ? res.headers['set-cookie']
    : [res.headers['set-cookie']].filter(Boolean);
  const sess = setCookies.find((c) => c.startsWith('homenet_session='));
  assert.ok(sess, 'expected session cookie');
  return sess.split(';')[0];
}

function createTestApp(dir) {
  return createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
  });
}

test('Personal Notes: auth gate, CRUD, archive/restore/delete, calendar counts, export & image upload', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-personal-notes-'));
  const app = createTestApp(dir);
  const { port } = await app.start();

  try {
    // 1. Unauthenticated requests blocked with 401
    const unauthNotes = await sendHttp(port, { path: '/api/personal/notes' });
    assert.equal(unauthNotes.status, 401);
    const unauthStatus = await sendHttp(port, { path: '/api/personal/ledger/lock-status' });
    assert.equal(unauthStatus.status, 401);

    const cookie = await loginSession(port);
    const authHeaders = { Cookie: cookie };

    // 2. Upload valid PNG attachment for notes (no secondary PIN required)
    const uploadRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/attachments',
      headers: authHeaders,
      body: {
        module: 'notes',
        filename: 'snapshot.png',
        dataBase64: `data:image/png;base64,${TINY_PNG_B64}`,
      },
    });
    assert.equal(uploadRes.status, 201);
    assert.equal(uploadRes.json.ok, true);
    const att = uploadRes.json.attachment;
    assert.equal(att.module, 'notes');
    assert.equal(att.mimeType, 'image/png');
    assert.equal(att.sizeBytes, TINY_PNG_BUF.length);

    // Fetch attachment and verify security & cache headers
    const getAtt = await sendHttp(port, { path: att.url, headers: authHeaders });
    assert.equal(getAtt.status, 200);
    assert.equal(getAtt.headers['content-type'], 'image/png');
    assert.equal(getAtt.headers['x-content-type-options'], 'nosniff');
    assert.equal(getAtt.headers['cache-control'], 'private, max-age=300');
    assert.deepEqual(getAtt.buf, TINY_PNG_BUF);

    // 2b. Upload valid PNG via multipart/form-data (WAF-safe binary upload)
    const boundary = '----HomeNetTestBoundary7MA4YWxkTrZu0gW';
    const mpParts = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="module"\r\n\r\nnotes\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="filename"\r\n\r\nmp-shot.png\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="mp-shot.png"\r\nContent-Type: image/png\r\n\r\n`),
      TINY_PNG_BUF,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const mpRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/attachments',
      headers: { ...authHeaders, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body: mpParts,
    });
    assert.equal(mpRes.status, 201);
    assert.equal(mpRes.json.ok, true);
    assert.equal(mpRes.json.attachment.mimeType, 'image/png');
    assert.equal(mpRes.json.attachment.filename, 'mp-shot.png');
    const mpGet = await sendHttp(port, { path: mpRes.json.attachment.url, headers: authHeaders });
    assert.equal(mpGet.status, 200);
    assert.deepEqual(mpGet.buf, TINY_PNG_BUF);

    // Reject non-whitelisted attachment (SVG/text)
    const badAtt = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/attachments',
      headers: authHeaders,
      body: {
        module: 'notes',
        filename: 'evil.svg',
        dataBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64'),
      },
    });
    assert.equal(badAtt.status, 400);

    // 3. Notes validation checks
    const emptyNote = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/notes',
      headers: authHeaders,
      body: { title: '只有标题没正文没图', body: '   ', images: [] },
    });
    assert.equal(emptyNote.status, 400);

    const tooLongTitle = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/notes',
      headers: authHeaders,
      body: { title: 'a'.repeat(81), body: 'valid' },
    });
    assert.equal(tooLongTitle.status, 400);

    const tooManyImages = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/notes',
      headers: authHeaders,
      body: { body: 'valid', images: Array.from({ length: 10 }, (_, i) => `/api/personal/attachments/x${i}`) },
    });
    assert.equal(tooManyImages.status, 400);

    // 4. Create multiple notes across dates & months
    const n1Res = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/notes',
      headers: authHeaders,
      body: {
        title: '周末咖啡馆',
        body: '试了一款埃塞俄比亚手冲，花香很明显。',
        occurredAt: '2026-04-12T09:30:00.000Z',
        location: '上海静安',
        images: [att.url],
      },
    });
    assert.equal(n1Res.status, 201);
    const n1 = n1Res.json.note;
    assert.deepEqual(n1.images, [att.url]);

    const n2Res = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/notes',
      headers: authHeaders,
      body: {
        title: '',
        body: '',
        occurredAt: '2026-04-12T15:00:00.000Z',
        images: [att.url],
      },
    });
    assert.equal(n2Res.status, 201);
    const n2 = n2Res.json.note;

    const n3Res = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/notes',
      headers: authHeaders,
      body: {
        title: '三月复盘',
        body: '整理了家庭网络路由方案。',
        occurredAt: '2026-03-20T20:00:00.000Z',
        location: '家中书房',
      },
    });
    assert.equal(n3Res.status, 201);
    const n3 = n3Res.json.note;

    // 5. List, order (occurred_at DESC), month filter, search & calendarCounts
    const listAll = await sendHttp(port, { path: '/api/personal/notes', headers: authHeaders });
    assert.equal(listAll.status, 200);
    assert.equal(listAll.json.total, 3);
    assert.equal(listAll.json.archivedCount, 0);
    assert.deepEqual(
      listAll.json.notes.map((n) => n.id),
      [n2.id, n1.id, n3.id]
    );
    assert.equal(listAll.json.calendarCounts['2026-04-12'], 2);
    assert.equal(listAll.json.calendarCounts['2026-03-20'], 1);

    const listApril = await sendHttp(port, {
      path: '/api/personal/notes?month=2026-04&q=' + encodeURIComponent('咖啡'),
      headers: authHeaders,
    });
    assert.equal(listApril.status, 200);
    assert.equal(listApril.json.total, 1);
    assert.equal(listApril.json.notes[0].id, n1.id);

    // 6. Edit active note
    const editN1 = await sendHttp(port, {
      method: 'PUT',
      path: `/api/personal/notes/${n1.id}`,
      headers: authHeaders,
      body: { title: '周末咖啡馆（已更新）', location: '上海徐汇' },
    });
    assert.equal(editN1.status, 200);
    assert.equal(editN1.json.note.title, '周末咖啡馆（已更新）');
    assert.equal(editN1.json.note.location, '上海徐汇');

    // 7. Archive -> blocks edit -> shows in archived -> restore -> edit works again
    const archN1 = await sendHttp(port, {
      method: 'POST',
      path: `/api/personal/notes/${n1.id}/archive`,
      headers: authHeaders,
    });
    assert.equal(archN1.status, 200);
    assert.equal(archN1.json.note.archived, true);

    const editArchived = await sendHttp(port, {
      method: 'PUT',
      path: `/api/personal/notes/${n1.id}`,
      headers: authHeaders,
      body: { title: '尝试编辑已归档' },
    });
    assert.equal(editArchived.status, 409);

    const listArchived = await sendHttp(port, {
      path: '/api/personal/notes?status=archived',
      headers: authHeaders,
    });
    assert.equal(listArchived.status, 200);
    assert.equal(listArchived.json.total, 1);
    assert.equal(listArchived.json.archivedCount, 1);
    assert.equal(listArchived.json.notes[0].id, n1.id);

    const restoreN1 = await sendHttp(port, {
      method: 'POST',
      path: `/api/personal/notes/${n1.id}/restore`,
      headers: authHeaders,
    });
    assert.equal(restoreN1.status, 200);
    assert.equal(restoreN1.json.note.archived, false);

    // 8. Delete rules: active requires force=1, archived deletes directly
    const delActiveNoForce = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/personal/notes/${n2.id}`,
      headers: authHeaders,
    });
    assert.equal(delActiveNoForce.status, 400);

    const delActiveForce = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/personal/notes/${n2.id}?force=1`,
      headers: authHeaders,
    });
    assert.equal(delActiveForce.status, 200);
    assert.equal(delActiveForce.json.deleted, true);

    await sendHttp(port, { method: 'POST', path: `/api/personal/notes/${n3.id}/archive`, headers: authHeaders });
    const delArchived = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/personal/notes/${n3.id}`,
      headers: authHeaders,
    });
    assert.equal(delArchived.status, 200);

    // 9. Export Markdown & JSON
    const expMd = await sendHttp(port, { path: '/api/personal/notes/export?format=md', headers: authHeaders });
    assert.equal(expMd.status, 200);
    assert.match(expMd.headers['content-type'], /text\/markdown/);
    assert.ok(expMd.text.includes('周末咖啡馆（已更新）'));

    const expJson = await sendHttp(port, { path: '/api/personal/notes/export?format=json', headers: authHeaders });
    assert.equal(expJson.status, 200);
    assert.equal(expJson.json.total, 1);
    assert.equal(expJson.json.notes[0].id, n1.id);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Personal Ledger Secondary PIN Lock: setup, 423 gate, rate-limit 429, unlock, immediate lock, change PIN & zero settings leak', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-personal-pin-'));
  const app = createTestApp(dir);
  const { port } = await app.start();

  try {
    const cookie1 = await loginSession(port);
    const headers1 = { Cookie: cookie1 };

    // 1. Initial lock status: pinConfigured=false, unlocked=false
    const st0 = await sendHttp(port, { path: '/api/personal/ledger/lock-status', headers: headers1 });
    assert.equal(st0.status, 200);
    assert.deepEqual(st0.json, { pinConfigured: false, unlocked: false, expiresAt: null });

    // 2. All ledger endpoints & ledger attachment upload return 423 when locked
    const lockedOverview = await sendHttp(port, { path: '/api/personal/ledger/overview', headers: headers1 });
    assert.equal(lockedOverview.status, 423);
    assert.equal(lockedOverview.json.locked, true);
    assert.equal(lockedOverview.json.pinConfigured, false);

    const lockedAttUpload = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/attachments',
      headers: headers1,
      body: { module: 'ledger', filename: 'bill.png', dataBase64: TINY_PNG_B64 },
    });
    assert.equal(lockedAttUpload.status, 423);

    // 3. Reject weak / invalid PIN format
    const shortPin = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/pin',
      headers: headers1,
      body: { pin: '123' },
    });
    assert.equal(shortPin.status, 400);

    const spacePin = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/pin',
      headers: headers1,
      body: { pin: '12 34' },
    });
    assert.equal(spacePin.status, 400);

    // 4. First-time setup auto-unlocks session
    const setupPin = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/pin',
      headers: headers1,
      body: { pin: '2580' },
    });
    assert.equal(setupPin.status, 200);
    assert.equal(setupPin.json.ok, true);
    assert.equal(setupPin.json.pinConfigured, true);
    assert.equal(setupPin.json.unlocked, true);
    assert.ok(Date.parse(setupPin.json.expiresAt) > Date.now() + 10 * 60 * 1000);

    // Verify PIN hash is NEVER leaked in settings or export-config
    const settingsRes = await sendHttp(port, { path: '/api/settings', headers: headers1 });
    assert.equal(settingsRes.status, 200);
    assert.ok(!settingsRes.text.includes('ledger_pin_hash'));
    assert.ok(!settingsRes.text.includes('scrypt$'));

    const exportCfg = await sendHttp(port, { path: '/api/export-config', headers: headers1 });
    assert.equal(exportCfg.status, 200);
    assert.ok(!exportCfg.text.includes('ledger_pin_hash'));
    assert.ok(!exportCfg.text.includes('scrypt$'));

    // Unlocked overview succeeds
    const ovUnlocked = await sendHttp(port, { path: '/api/personal/ledger/overview', headers: headers1 });
    assert.equal(ovUnlocked.status, 200);

    // 5. Immediate lock -> returns 423 again
    const lockRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/lock',
      headers: headers1,
    });
    assert.equal(lockRes.status, 200);
    assert.equal(lockRes.json.unlocked, false);

    const ovAfterLock = await sendHttp(port, { path: '/api/personal/ledger/overview', headers: headers1 });
    assert.equal(ovAfterLock.status, 423);
    assert.equal(ovAfterLock.json.pinConfigured, true);

    // 6. Rate limiting: 10 consecutive wrong PIN attempts -> 11th returns 429
    for (let i = 0; i < 10; i++) {
      const wrong = await sendHttp(port, {
        method: 'POST',
        path: '/api/personal/ledger/unlock',
        headers: headers1,
        body: { pin: '0000' },
      });
      assert.equal(wrong.status, 403);
    }
    const rateLimited = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/unlock',
      headers: headers1,
      body: { pin: '2580' },
    });
    assert.equal(rateLimited.status, 429);
    assert.ok(Number(rateLimited.headers['retry-after']) > 0);

    // 7. Fresh session can unlock with correct PIN and change PIN
    const cookie2 = await loginSession(port);
    const headers2 = { Cookie: cookie2 };

    const unlockOk = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/unlock',
      headers: headers2,
      body: { pin: '2580' },
    });
    assert.equal(unlockOk.status, 200);
    assert.equal(unlockOk.json.unlocked, true);

    // Changing PIN without valid currentPin fails with 403
    const badChange = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/pin',
      headers: headers2,
      body: { currentPin: 'wrong', pin: '9630' },
    });
    assert.equal(badChange.status, 403);

    // Changing PIN with valid currentPin succeeds and auto-unlocks
    const goodChange = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/pin',
      headers: headers2,
      body: { currentPin: '2580', pin: '9630' },
    });
    assert.equal(goodChange.status, 200);
    assert.equal(goodChange.json.unlocked, true);

    // Lock and verify new PIN works while old PIN fails
    await sendHttp(port, { method: 'POST', path: '/api/personal/ledger/lock', headers: headers2 });
    const oldPinFail = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/unlock',
      headers: headers2,
      body: { pin: '2580' },
    });
    assert.equal(oldPinFail.status, 403);

    const newPinOk = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/unlock',
      headers: headers2,
      body: { pin: '9630' },
    });
    assert.equal(newPinOk.status, 200);
    assert.equal(newPinOk.json.unlocked, true);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Personal Ledger: CRUD, contacts summary, categories, groups, cross-batch pay & atomic revoke, CSV export & ledger attachment 423', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-personal-ledger-'));
  const app = createTestApp(dir);
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const headers = { Cookie: cookie };

    // Setup secondary PIN (auto-unlocks)
    const pinRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/pin',
      headers,
      body: { pin: '1357' },
    });
    assert.equal(pinRes.status, 200);

    // 1. Entry validation checks
    for (const badBody of [
      { person: '', kind: 'lend', amount: 1000 },
      { person: '张三', kind: 'invalid_kind', amount: 1000 },
      { person: '张三', kind: 'lend', amount: 12.34 },
      { person: '张三', kind: 'lend', amount: 0 },
      { person: '张三', kind: 'lend', amount: -500 },
      { person: '张三', kind: 'lend', amount: 1000, channel: '火星转账' },
      { person: '张三', kind: 'lend', amount: 1000, images: ['a', 'b', 'c', 'd'] },
    ]) {
      const r = await sendHttp(port, {
        method: 'POST',
        path: '/api/personal/ledger/entries',
        headers,
        body: badBody,
      });
      assert.equal(r.status, 400, `Expected 400 for ${JSON.stringify(badBody)}`);
    }

    // 2. Upload ledger attachment & notes attachment
    const ledgerAttRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/attachments',
      headers,
      body: { module: 'ledger', filename: 'receipt.png', dataBase64: TINY_PNG_B64 },
    });
    assert.equal(ledgerAttRes.status, 201);
    const ledgerAtt = ledgerAttRes.json.attachment;

    const noteAttRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/attachments',
      headers,
      body: { module: 'notes', filename: 'memo.png', dataBase64: TINY_PNG_B64 },
    });
    assert.equal(noteAttRes.status, 201);
    const noteAtt = noteAttRes.json.attachment;

    // 3. Custom category
    const catRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/categories',
      headers,
      body: { name: '周转借款', baseKind: 'lend' },
    });
    assert.equal(catRes.status, 201);
    const cat = catRes.json.category;

    // 4. Create ledger entries across contacts
    const e1 = (
      await sendHttp(port, {
        method: 'POST',
        path: '/api/personal/ledger/entries',
        headers,
        body: {
          person: '张三',
          kind: 'lend',
          amount: 10000, // 100.00
          date: '2026-03-01',
          channel: '微信',
          note: '第一笔周转',
          categoryId: cat.id,
          images: [ledgerAtt.url],
        },
      })
    ).json.entry;

    const e2 = (
      await sendHttp(port, {
        method: 'POST',
        path: '/api/personal/ledger/entries',
        headers,
        body: {
          person: '张三',
          kind: 'lend',
          amount: 20000, // 200.00
          date: '2026-03-10',
          channel: '支付宝',
          note: '第二笔周转',
        },
      })
    ).json.entry;

    const e3 = (
      await sendHttp(port, {
        method: 'POST',
        path: '/api/personal/ledger/entries',
        headers,
        body: {
          person: '李四',
          kind: 'borrow',
          amount: 50000, // 500.00
          date: '2026-03-12',
          channel: '银行卡',
          note: '临时借款',
        },
      })
    ).json.entry;

    const e4 = (
      await sendHttp(port, {
        method: 'POST',
        path: '/api/personal/ledger/entries',
        headers,
        body: {
          person: '李四',
          kind: 'repay',
          amount: 15000, // 150.00
          date: '2026-03-20',
          channel: '银行卡',
          parentId: e3.id,
          note: '先还150',
        },
      })
    ).json.entry;

    const e5 = (
      await sendHttp(port, {
        method: 'POST',
        path: '/api/personal/ledger/entries',
        headers,
        body: {
          person: '王五',
          kind: 'gift_out',
          amount: 60000,
          date: '2026-04-01',
          channel: '红包',
          note: '婚礼随礼',
        },
      })
    ).json.entry;

    const e6 = (
      await sendHttp(port, {
        method: 'POST',
        path: '/api/personal/ledger/entries',
        headers,
        body: {
          person: '王五',
          kind: 'gift_in',
          amount: 20000,
          date: '2026-04-05',
          channel: '微信',
          note: '回礼',
        },
      })
    ).json.entry;
    assert.ok(e4.id && e5.id && e6.id);

    // Edit e2 note
    const updE2 = await sendHttp(port, {
      method: 'PUT',
      path: `/api/personal/ledger/entries/${e2.id}`,
      headers,
      body: { note: '第二笔周转（补录）' },
    });
    assert.equal(updE2.status, 200);
    assert.equal(updE2.json.entry.note, '第二笔周转（补录）');

    // 5. Create group for 张三 combining e1 (10000) + e2 (20000)
    const grpRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/ledger/groups',
      headers,
      body: {
        person: '张三',
        name: '2026春季借款批次',
        note: '合并催收',
        memberIds: [e1.id, e2.id],
      },
    });
    assert.equal(grpRes.status, 201);
    const grp = grpRes.json.group;
    assert.equal(grp.totalAmount, 30000);
    assert.equal(grp.paidAmount, 0);
    assert.equal(grp.remainingAmount, 30000);
    assert.equal(grp.members.length, 2);

    // Overpay rejected cleanly without allowOverpay
    const overpayRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/personal/ledger/groups/${grp.id}/pay`,
      headers,
      body: { amount: 35000, date: '2026-04-10', channel: '微信' },
    });
    assert.equal(overpayRes.status, 400);
    assert.equal(overpayRes.json.code, 'OVERPAY');
    assert.equal(overpayRes.json.remainingAmount, 30000);
    assert.equal(overpayRes.json.overpayAmount, 5000);

    // 6. Cross-batch group payment of 15000 cents -> FIFO splits 10000 to e1, 5000 to e2
    const payRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/personal/ledger/groups/${grp.id}/pay`,
      headers,
      body: {
        amount: 15000,
        date: '2026-04-10',
        channel: '微信',
        note: '整笔还150元',
      },
    });
    assert.equal(payRes.status, 201);
    assert.equal(payRes.json.ok, true);
    assert.equal(payRes.json.entries.length, 2);
    assert.deepEqual(
      payRes.json.entries.map((x) => ({ parentId: x.parentId, kind: x.kind, amount: x.amount })),
      [
        { parentId: e1.id, kind: 'collect', amount: 10000 },
        { parentId: e2.id, kind: 'collect', amount: 5000 },
      ]
    );
    assert.equal(payRes.json.group.paidAmount, 15000);
    assert.equal(payRes.json.group.remainingAmount, 15000);
    const gpId = payRes.json.payment.id;

    // 7. Verify overview summary & contacts aggregation after group payment
    const ov1 = await sendHttp(port, { path: '/api/personal/ledger/overview', headers });
    assert.equal(ov1.status, 200);
    assert.deepEqual(ov1.json.summary, {
      totalLent: 30000,
      totalCollected: 15000,
      netReceivable: 15000,
      totalBorrowed: 50000,
      totalRepaid: 15000,
      netPayable: 35000,
      totalGiftOut: 60000,
      totalGiftIn: 20000,
      contactCount: 3,
      entryCount: 8, // 6 original + 2 group payment child entries
    });
    const zhangsan = ov1.json.contacts.find((c) => c.person === '张三');
    assert.equal(zhangsan.lent, 30000);
    assert.equal(zhangsan.collected, 15000);
    assert.equal(zhangsan.receivable, 15000);

    // Filter overview by person & groupId
    const ovGroup = await sendHttp(port, {
      path: `/api/personal/ledger/overview?groupId=${grp.id}`,
      headers,
    });
    assert.equal(ovGroup.status, 200);
    assert.equal(ovGroup.json.entries.length, 4); // e1, e2 + 2 child collect entries

    // 8. Export CSV (UTF-8 BOM + exact yuan formatting)
    const csvRes = await sendHttp(port, {
      path: '/api/personal/ledger/export?format=csv',
      headers,
    });
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers['content-type'], /text\/csv/);
    assert.equal(csvRes.text.charCodeAt(0), 0xfeff, 'CSV must begin with UTF-8 BOM');
    assert.ok(csvRes.text.includes('张三,借出,周转借款,100.00,微信'));
    assert.ok(csvRes.text.includes('李四,借入,,500.00,银行卡'));

    // 9. Atomically revoke group payment -> restores balances & deletes both child entries
    const revokeRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/personal/ledger/group-payments/${gpId}/revoke`,
      headers,
    });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.json.revokedEntriesCount, 2);
    assert.equal(revokeRes.json.payment.revoked, true);
    assert.equal(revokeRes.json.group.paidAmount, 0);
    assert.equal(revokeRes.json.group.remainingAmount, 30000);

    // Double revoke fails with 409
    const revokeAgain = await sendHttp(port, {
      method: 'POST',
      path: `/api/personal/ledger/group-payments/${gpId}/revoke`,
      headers,
    });
    assert.equal(revokeAgain.status, 409);

    const ov2 = await sendHttp(port, { path: '/api/personal/ledger/overview', headers });
    assert.equal(ov2.json.summary.totalCollected, 0);
    assert.equal(ov2.json.summary.netReceivable, 30000);
    assert.equal(ov2.json.summary.entryCount, 6);

    // 9b. Editing an entry's groupId syncs personal_ledger_groups.member_ids_json
    const detachRes = await sendHttp(port, {
      method: 'PUT',
      path: `/api/personal/ledger/entries/${e2.id}`,
      headers,
      body: { groupId: '' },
    });
    assert.equal(detachRes.status, 200);
    assert.equal(detachRes.json.entry.groupId, '');
    const ovDetached = await sendHttp(port, { path: '/api/personal/ledger/overview', headers });
    const grpAfterDetach = ovDetached.json.groups.find((g) => g.id === grp.id);
    assert.deepEqual(grpAfterDetach.memberIds, [e1.id]);

    const reattachRes = await sendHttp(port, {
      method: 'PUT',
      path: `/api/personal/ledger/entries/${e2.id}`,
      headers,
      body: { groupId: grp.id },
    });
    assert.equal(reattachRes.status, 200);
    assert.equal(reattachRes.json.entry.groupId, grp.id);
    const ovReattached = await sendHttp(port, { path: '/api/personal/ledger/overview', headers });
    const grpAfterReattach = ovReattached.json.groups.find((g) => g.id === grp.id);
    assert.deepEqual(grpAfterReattach.memberIds, [e1.id, e2.id]);

    // Delete category & entry
    const delCat = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/personal/ledger/categories/${cat.id}`,
      headers,
    });
    assert.equal(delCat.status, 200);

    const delEntry = await sendHttp(port, {
      method: 'DELETE',
      path: `/api/personal/ledger/entries/${e6.id}`,
      headers,
    });
    assert.equal(delEntry.status, 200);

    // 10. Ledger attachment GET works while unlocked, returns 423 after locking, while notes attachment stays 200!
    const getLedgerAttUnlocked = await sendHttp(port, { path: ledgerAtt.url, headers });
    assert.equal(getLedgerAttUnlocked.status, 200);
    assert.deepEqual(getLedgerAttUnlocked.buf, TINY_PNG_BUF);

    await sendHttp(port, { method: 'POST', path: '/api/personal/ledger/lock', headers });

    const getLedgerAttLocked = await sendHttp(port, { path: ledgerAtt.url, headers });
    assert.equal(getLedgerAttLocked.status, 423);
    assert.equal(getLedgerAttLocked.json.locked, true);

    const getNoteAttWhileLedgerLocked = await sendHttp(port, { path: noteAtt.url, headers });
    assert.equal(getNoteAttWhileLedgerLocked.status, 200);
    assert.deepEqual(getNoteAttWhileLedgerLocked.buf, TINY_PNG_BUF);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Migration script migrate-xiaozhan-to-homenet.py: dry-run, user filtering, attachments copy & idempotency', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-xz-migrate-'));
  const xzDir = path.join(tmpDir, 'xiaozhan');
  const hubDir = path.join(tmpDir, 'homenet');
  fs.mkdirSync(path.join(xzDir, 'attachments'), { recursive: true });
  fs.mkdirSync(hubDir, { recursive: true });

  // Prepare source attachment files
  fs.writeFileSync(path.join(xzDir, 'attachments', 'note-pic-1.png'), TINY_PNG_BUF);
  fs.writeFileSync(path.join(xzDir, 'attachments', 'ledger-pic-1.png'), TINY_PNG_BUF);

  // Build synthetic auth.sqlite
  const authDb = new DatabaseSync(path.join(xzDir, 'auth.sqlite'));
  authDb.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL);
    INSERT INTO users (id, username) VALUES ('u_admin', 'admin'), ('u_test', 'test_account');
  `);
  authDb.close();

  // Build synthetic notes.sqlite
  const notesDb = new DatabaseSync(path.join(xzDir, 'notes.sqlite'));
  notesDb.exec(`
    CREATE TABLE notes (
      id TEXT PRIMARY KEY, user_id TEXT, title TEXT, body TEXT, occurred_at TEXT,
      location TEXT, images_json TEXT, archived_at TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT
    );
    CREATE TABLE attachments (
      id TEXT PRIMARY KEY, user_id TEXT, filename TEXT, mime_type TEXT, size_bytes INTEGER,
      sha256 TEXT, storage_relpath TEXT, created_at TEXT
    );
    INSERT INTO attachments VALUES
      ('na1', 'u_admin', 'pic1.png', 'image/png', ${TINY_PNG_BUF.length}, '', 'attachments/note-pic-1.png', '2026-01-01T00:00:00Z'),
      ('na_other', 'u_test', 'other.png', 'image/png', 10, '', 'attachments/other.png', '2026-01-01T00:00:00Z');
    INSERT INTO notes VALUES
      ('n1', 'u_admin', '栖序第一条', '搬家到 HomeNet Hub', '2026-02-01T10:00:00Z', '上海', '["na1"]', '', '2026-02-01T10:00:00Z', '2026-02-01T10:00:00Z', ''),
      ('n_del', 'u_admin', '已删记录', '不应迁移', '2026-02-02T10:00:00Z', '', '[]', '', '2026-02-02T10:00:00Z', '2026-02-02T10:00:00Z', '2026-02-03T00:00:00Z'),
      ('n_other', 'u_test', '测试账号记录', '不应迁移', '2026-02-02T10:00:00Z', '', '[]', '', '2026-02-02T10:00:00Z', '2026-02-02T10:00:00Z', '');
  `);
  notesDb.close();

  // Build synthetic ledger.sqlite (with ledger_groups + group_members join table)
  const ledgerDb = new DatabaseSync(path.join(xzDir, 'ledger.sqlite'));
  ledgerDb.exec(`
    CREATE TABLE categories (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, base_kind TEXT, created_at TEXT);
    CREATE TABLE ledger_groups (id TEXT PRIMARY KEY, user_id TEXT, person TEXT, name TEXT, note TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
    CREATE TABLE group_members (group_id TEXT, entry_id TEXT);
    CREATE TABLE group_payments (id TEXT PRIMARY KEY, user_id TEXT, group_id TEXT, person TEXT, amount INTEGER, date TEXT, channel TEXT, note TEXT, created_at TEXT, revoked_at TEXT);
    CREATE TABLE entries (
      id TEXT PRIMARY KEY, user_id TEXT, person TEXT, kind TEXT, amount INTEGER, date TEXT,
      channel TEXT, note TEXT, images_json TEXT, parent_id TEXT, category_id TEXT, group_id TEXT,
      group_payment_id TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT
    );
    CREATE TABLE attachments (
      id TEXT PRIMARY KEY, user_id TEXT, filename TEXT, mime_type TEXT, size_bytes INTEGER,
      sha256 TEXT, storage_relpath TEXT, created_at TEXT
    );
    INSERT INTO categories VALUES
      ('c1', 'u_admin', '好友周转', 'lend', '2026-01-01T00:00:00Z'),
      ('c_other', 'u_test', '测试分类', 'lend', '2026-01-01T00:00:00Z');
    INSERT INTO attachments VALUES
      ('la1', 'u_admin', 'slip.png', 'image/png', ${TINY_PNG_BUF.length}, '', 'attachments/ledger-pic-1.png', '2026-01-02T00:00:00Z');
    INSERT INTO ledger_groups VALUES
      ('g1', 'u_admin', '老王', '装修借款', '分两笔', '2026-01-05T00:00:00Z', '2026-01-05T00:00:00Z', ''),
      ('g_other', 'u_test', '测试人', '测试组', '', '2026-01-05T00:00:00Z', '2026-01-05T00:00:00Z', '');
    INSERT INTO entries VALUES
      ('e1', 'u_admin', '老王', 'lend', 50000, '2026-01-02', '微信', '第一笔', '["la1"]', '', 'c1', '', '', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z', ''),
      ('e2', 'u_admin', '老王', 'collect', 20000, '2026-01-10', '微信', '组还款子记录', '[]', 'e1', '', 'g1', 'gp1', '2026-01-10T00:00:00Z', '2026-01-10T00:00:00Z', ''),
      ('e_del', 'u_admin', '老王', 'lend', 99999, '2026-01-03', '微信', '已删', '[]', '', '', '', '', '2026-01-03T00:00:00Z', '2026-01-03T00:00:00Z', '2026-01-04T00:00:00Z'),
      ('e_other', 'u_test', '其他人', 'lend', 88888, '2026-01-03', '微信', '测试账号', '[]', '', '', '', '', '2026-01-03T00:00:00Z', '2026-01-03T00:00:00Z', '');
    INSERT INTO group_members VALUES ('g1', 'e1');
    INSERT INTO group_payments VALUES
      ('gp1', 'u_admin', 'g1', '老王', 20000, '2026-01-10', '微信', '首期还款', '2026-01-10T00:00:00Z', '');
  `);
  ledgerDb.close();

  const scriptPath = path.join(ROOT_DIR, 'scripts', 'migrate-xiaozhan-to-homenet.py');
  const homenetDbPath = path.join(hubDir, 'homenet-hub.sqlite');
  const attachmentsDir = path.join(hubDir, 'personal-attachments');
  const pythonBin = process.platform === 'win32' ? 'python' : 'python3';

  try {
    // 1. Dry run
    const dryRun = spawnSync(
      pythonBin,
      [
        scriptPath,
        '--xiaozhan-dir', xzDir,
        '--homenet-db', homenetDbPath,
        '--attachments-dir', attachmentsDir,
        '--username', 'admin',
        '--dry-run',
      ],
      { encoding: 'utf8' }
    );
    assert.equal(dryRun.status, 0, dryRun.stderr);
    const dryJson = JSON.parse(dryRun.stdout);
    assert.equal(dryJson.ok, true);
    assert.equal(dryJson.dryRun, true);
    assert.equal(dryJson.sourceUserId, 'u_admin');
    assert.equal(dryJson.stats.notes.inserted, 1);
    assert.equal(dryJson.stats.ledgerCategories.inserted, 1);
    assert.equal(dryJson.stats.ledgerGroups.inserted, 1);
    assert.equal(dryJson.stats.ledgerGroupPayments.inserted, 1);
    assert.equal(dryJson.stats.ledgerEntries.inserted, 2);
    assert.equal(dryJson.stats.attachments.inserted, 2);
    assert.equal(fs.existsSync(homenetDbPath), false, 'dry-run must not create target DB');

    // 2. Real run
    const run1 = spawnSync(
      pythonBin,
      [
        scriptPath,
        '--xiaozhan-dir', xzDir,
        '--homenet-db', homenetDbPath,
        '--attachments-dir', attachmentsDir,
        '--username', 'admin',
      ],
      { encoding: 'utf8' }
    );
    assert.equal(run1.status, 0, run1.stderr);
    const r1 = JSON.parse(run1.stdout);
    assert.equal(r1.stats.notes.inserted, 1);
    assert.equal(r1.stats.ledgerEntries.inserted, 2);
    assert.equal(r1.stats.attachments.filesCopied, 2);
    assert.equal(r1.stats.attachments.missingFiles.length, 0);

    // 3. Second run -> strictly idempotent (zero inserts, all skipped)
    const run2 = spawnSync(
      pythonBin,
      [
        scriptPath,
        '--xiaozhan-dir', xzDir,
        '--homenet-db', homenetDbPath,
        '--attachments-dir', attachmentsDir,
        '--username', 'admin',
      ],
      { encoding: 'utf8' }
    );
    assert.equal(run2.status, 0, run2.stderr);
    const r2 = JSON.parse(run2.stdout);
    assert.equal(r2.stats.notes.inserted, 0);
    assert.equal(r2.stats.notes.skipped, 1);
    assert.equal(r2.stats.ledgerCategories.inserted, 0);
    assert.equal(r2.stats.ledgerCategories.skipped, 1);
    assert.equal(r2.stats.ledgerGroups.inserted, 0);
    assert.equal(r2.stats.ledgerGroups.skipped, 1);
    assert.equal(r2.stats.ledgerGroupPayments.inserted, 0);
    assert.equal(r2.stats.ledgerGroupPayments.skipped, 1);
    assert.equal(r2.stats.ledgerEntries.inserted, 0);
    assert.equal(r2.stats.ledgerEntries.skipped, 2);
    assert.equal(r2.stats.attachments.inserted, 0);
    assert.equal(r2.stats.attachments.skipped, 2);
    assert.equal(r2.stats.attachments.filesReused, 2);

    // 4. Boot HomeNet Hub against migrated DB and verify notes, ledger & attachments serve cleanly
    const app = createTestApp(hubDir);
    const { port } = await app.start();
    try {
      const cookie = await loginSession(port);
      const headers = { Cookie: cookie };

      const notesRes = await sendHttp(port, { path: '/api/personal/notes', headers });
      assert.equal(notesRes.status, 200);
      assert.equal(notesRes.json.total, 1);
      assert.equal(notesRes.json.notes[0].id, 'xz_note_n1');
      assert.equal(notesRes.json.notes[0].images[0], '/api/personal/attachments/xz_att_note_na1');

      const noteImgRes = await sendHttp(port, {
        path: '/api/personal/attachments/xz_att_note_na1',
        headers,
      });
      assert.equal(noteImgRes.status, 200);
      assert.deepEqual(noteImgRes.buf, TINY_PNG_BUF);

      // Ledger attachment is 423 until unlocked
      const lockedImg = await sendHttp(port, {
        path: '/api/personal/attachments/xz_att_ledger_la1',
        headers,
      });
      assert.equal(lockedImg.status, 423);

      // Set PIN & verify migrated ledger overview + attachment
      await sendHttp(port, {
        method: 'POST',
        path: '/api/personal/ledger/pin',
        headers,
        body: { pin: '2468' },
      });

      const ovRes = await sendHttp(port, { path: '/api/personal/ledger/overview', headers });
      assert.equal(ovRes.status, 200);
      assert.equal(ovRes.json.summary.totalLent, 50000);
      assert.equal(ovRes.json.summary.totalCollected, 20000);
      assert.equal(ovRes.json.summary.netReceivable, 30000);
      assert.equal(ovRes.json.groups.length, 1);
      assert.equal(ovRes.json.groups[0].id, 'xz_grp_g1');
      assert.deepEqual(ovRes.json.groups[0].memberIds, ['xz_led_e1']);
      assert.equal(ovRes.json.groups[0].remainingAmount, 30000);

      const ledgerImgRes = await sendHttp(port, {
        path: '/api/personal/attachments/xz_att_ledger_la1',
        headers,
      });
      assert.equal(ledgerImgRes.status, 200);
      assert.deepEqual(ledgerImgRes.buf, TINY_PNG_BUF);
    } finally {
      await app.stop();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function buildMultipartForm(fields = {}, file = null) {
  const boundary = '----HomeNetVideoTestBoundary987654';
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${String(v)}\r\n`,
        'utf8'
      )
    );
  }
  if (file) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.field || 'file'}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType || 'application/octet-stream'}\r\n\r\n`,
        'utf8'
      )
    );
    parts.push(file.buffer);
    parts.push(Buffer.from('\r\n', 'utf8'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(parts),
  };
}

test('Personal Notes Video Attachments: CSP media-src, MP4/MOV/WebM/OGG magic check, forged rejection & HTTP Range 206 streaming', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-personal-video-'));
  const app = createTestApp(dir);
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    const headers = { Cookie: cookie };

    // 1) HTML CSP MUST include media-src 'self' blob:
    const homeRes = await sendHttp(port, { path: '/', headers });
    assert.equal(homeRes.status, 200);
    assert.match(String(homeRes.headers['content-security-policy'] || ''), /media-src 'self' blob:/);

    // 2) Multipart upload valid MP4 (ftypisom magic + payload) -> 201, mimeType === 'video/mp4'
    const mp4Buf = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypisom', 'ascii'),
      Buffer.from([0x00, 0x00, 0x02, 0x00]),
      Buffer.from('isomiso2mp41', 'ascii'),
      Buffer.from('0123456789ABCDEF-video-payload-data', 'ascii'),
    ]);
    const mp4Form = buildMultipartForm(
      { module: 'notes' },
      { filename: 'clip.mp4', contentType: 'video/mp4', buffer: mp4Buf }
    );
    const mp4Upload = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/attachments',
      headers: { ...headers, 'Content-Type': mp4Form.contentType },
      body: mp4Form.body,
    });
    assert.equal(mp4Upload.status, 201);
    assert.equal(mp4Upload.json.ok, true);
    assert.equal(mp4Upload.json.attachment.mimeType, 'video/mp4');
    assert.equal(mp4Upload.json.attachment.sizeBytes, mp4Buf.length);
    const mp4Url = mp4Upload.json.attachment.url;

    // 3) Quick check MOV (ftypqt  ), WebM (1A 45 DF A3), OGG (OggS)
    const movBuf = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x14]), Buffer.from('ftypqt  ', 'ascii'), Buffer.alloc(16)]);
    const movForm = buildMultipartForm({ module: 'notes' }, { filename: 'iphone.mov', buffer: movBuf });
    const movUpload = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/attachments',
      headers: { ...headers, 'Content-Type': movForm.contentType },
      body: movForm.body,
    });
    assert.equal(movUpload.status, 201);
    assert.equal(movUpload.json.attachment.mimeType, 'video/quicktime');

    const webmBuf = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('webm-data', 'ascii')]);
    const webmForm = buildMultipartForm({ module: 'notes' }, { filename: 'screen.webm', buffer: webmBuf });
    const webmUpload = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/attachments',
      headers: { ...headers, 'Content-Type': webmForm.contentType },
      body: webmForm.body,
    });
    assert.equal(webmUpload.status, 201);
    assert.equal(webmUpload.json.attachment.mimeType, 'video/webm');

    const oggBuf = Buffer.concat([Buffer.from('OggS', 'ascii'), Buffer.from('theora-stream', 'ascii')]);
    const oggForm = buildMultipartForm({ module: 'notes' }, { filename: 'clip.ogv', buffer: oggBuf });
    const oggUpload = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/attachments',
      headers: { ...headers, 'Content-Type': oggForm.contentType },
      body: oggForm.body,
    });
    assert.equal(oggUpload.status, 201);
    assert.equal(oggUpload.json.attachment.mimeType, 'video/ogg');

    // 4) Reject forged non-video bytes disguised as .mp4 -> 400
    const forgedForm = buildMultipartForm(
      { module: 'notes' },
      { filename: 'fake.mp4', contentType: 'video/mp4', buffer: Buffer.from('<html>not a video</html>', 'utf8') }
    );
    const forgedRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/personal/attachments',
      headers: { ...headers, 'Content-Type': forgedForm.contentType },
      body: forgedForm.body,
    });
    assert.equal(forgedRes.status, 400);

    // 5) Full GET returns 200 + Accept-Ranges: bytes + full exact buffer
    const fullGet = await sendHttp(port, { path: mp4Url, headers });
    assert.equal(fullGet.status, 200);
    assert.equal(fullGet.headers['accept-ranges'], 'bytes');
    assert.equal(fullGet.headers['content-type'], 'video/mp4');
    assert.equal(Number(fullGet.headers['content-length']), mp4Buf.length);
    assert.deepEqual(fullGet.buf, mp4Buf);

    // 6) HEAD returns 200 + Accept-Ranges: bytes + Content-Length + empty body
    const headRes = await sendHttp(port, { method: 'HEAD', path: mp4Url, headers });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers['accept-ranges'], 'bytes');
    assert.equal(Number(headRes.headers['content-length']), mp4Buf.length);
    assert.equal(headRes.buf.length, 0);

    // 7) Range: bytes=0-15 -> 206 Partial Content + Content-Range + exact 16 bytes
    const rangeRes = await sendHttp(port, {
      path: mp4Url,
      headers: { ...headers, Range: 'bytes=0-15' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers['accept-ranges'], 'bytes');
    assert.equal(rangeRes.headers['content-range'], `bytes 0-15/${mp4Buf.length}`);
    assert.equal(Number(rangeRes.headers['content-length']), 16);
    assert.equal(rangeRes.buf.length, 16);
    assert.deepEqual(rangeRes.buf, mp4Buf.subarray(0, 16));

    // 8) Out-of-bounds Range -> 416 Range Not Satisfiable + Content-Range: bytes */total
    const badRangeRes = await sendHttp(port, {
      path: mp4Url,
      headers: { ...headers, Range: 'bytes=9999-10050' },
    });
    assert.equal(badRangeRes.status, 416);
    assert.equal(badRangeRes.headers['content-range'], `bytes */${mp4Buf.length}`);
  } finally {
    await app.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
