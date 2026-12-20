/**
 * Media Hub — Poster Proxy, Store & Adapter Security/Unit Tests
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, it } from 'node:test';

import {
  PLACEHOLDER_POSTER_SVG,
  getOrCreatePosterHmacKey,
  handlePosterProxyRequest,
  signPosterUrl,
  verifyPosterToken,
} from '../plugins/media-hub/server/poster-proxy.mjs';
import {
  ensureMediaHubSchema,
  evictPosterCacheLru,
  getEndpointHealth,
  getPosterCacheMeta,
  getShortCache,
  isCircuitOpen,
  listActiveWatchTasks,
  markWatchTaskNotified,
  recordEndpointFailure,
  recordEndpointSuccess,
  setShortCache,
  upsertPosterCacheMeta,
  upsertWatchTask,
} from '../plugins/media-hub/server/store.mjs';
import { discoverMedia } from '../plugins/media-hub/server/adapters/tmdb-douban.mjs';
import { searchMediaWeb } from '../plugins/media-hub/server/adapters/web-search.mjs';
import { searchMpTorrents } from '../plugins/media-hub/server/adapters/moviepilot.mjs';
import {
  clearQbSessionCache,
  createQbClient,
} from '../plugins/media-hub/server/adapters/qbittorrent.mjs';
import { searchEmbyItems } from '../plugins/media-hub/server/adapters/emby.mjs';
import { searchOpenList } from '../plugins/media-hub/server/adapters/openlist.mjs';

const tempDirs = [];

function createTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-hub-test-'));
  tempDirs.push(dir);
  const db = new DatabaseSync(':memory:');
  ensureMediaHubSchema(db);
  return {
    baseDir: dir,
    db,
    pluginCtx: {
      storage: { baseDir: dir },
      pluginDb: db,
    },
  };
}

function createMockRes() {
  const res = {
    statusCode: 0,
    headers: {},
    body: Buffer.alloc(0),
    ended: false,
    writeHead(status, headers = {}) {
      this.statusCode = status;
      this.headers = {};
      for (const [k, v] of Object.entries(headers)) {
        this.headers[k.toLowerCase()] = v;
      }
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        this.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      }
      this.ended = true;
    },
    json() {
      return JSON.parse(this.body.toString('utf8'));
    },
    text() {
      return this.body.toString('utf8');
    },
  };
  return res;
}

function makeFakeFetchResponse({
  status = 200,
  headers = {},
  body = Buffer.alloc(0),
  url = '',
} = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  const h = new Headers(headers);
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: h,
    async arrayBuffer() {
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
    async text() {
      return buf.toString('utf8');
    },
    async json() {
      return JSON.parse(buf.toString('utf8'));
    },
  };
}

afterEach(() => {
  clearQbSessionCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('media-hub poster-proxy signing & verification', () => {
  it('generates persisted HMAC key and signs/verifies all 4 structured sources', () => {
    const { baseDir } = createTempEnv();
    const key1 = getOrCreatePosterHmacKey(baseDir);
    const key2 = getOrCreatePosterHmacKey(baseDir);
    assert.equal(key1.length, 32);
    assert.ok(key1.equals(key2));
    assert.ok(fs.existsSync(path.join(baseDir, '.poster-hmac.key')));

    const cases = [
      { sourceKind: 'tmdb', target: 'w500/abc123_XYZ.jpg' },
      { sourceKind: 'douban', target: 'img2.doubanio.com/view/photo/s_ratio_poster/public/p12345.jpg' },
      { sourceKind: 'emby', target: 'item_987654-abc' },
      { sourceKind: 'mp', target: '/api/v1/system/img/123.webp' },
    ];

    for (const c of cases) {
      const signed = signPosterUrl({ baseDir, sourceKind: c.sourceKind, target: c.target, ttlSec: 3600 });
      assert.ok(signed.startsWith('/api/media-hub/poster?'));
      const u = new URL(signed, 'http://localhost');
      const v = verifyPosterToken({
        baseDir,
        src: u.searchParams.get('src'),
        exp: u.searchParams.get('exp'),
        sig: u.searchParams.get('sig'),
      });
      assert.deepEqual(v, { ok: true, sourceKind: c.sourceKind, target: c.target });
    }
  });

  it('rejects tampered src, exp, sig and expired tokens with 403 JSON', async () => {
    const { baseDir, pluginCtx } = createTempEnv();
    const signed = signPosterUrl({
      baseDir,
      sourceKind: 'tmdb',
      target: 'w500/poster.jpg',
      ttlSec: 3600,
    });
    const baseUrlObj = new URL(signed, 'http://localhost');
    const origSrc = baseUrlObj.searchParams.get('src');
    const origExp = baseUrlObj.searchParams.get('exp');
    const origSig = baseUrlObj.searchParams.get('sig');

    // Tampered src
    const tamperedSrcUrl = new URL(
      `/api/media-hub/poster?src=${Buffer.from('tmdb:w500/other.jpg').toString('base64url')}&exp=${origExp}&sig=${origSig}`,
      'http://localhost'
    );
    const res1 = createMockRes();
    await handlePosterProxyRequest({ req: { headers: {} }, res: res1, url: tamperedSrcUrl, pluginCtx });
    assert.equal(res1.statusCode, 403);
    assert.equal(res1.json().ok, false);

    // Tampered exp
    const tamperedExpUrl = new URL(
      `/api/media-hub/poster?src=${origSrc}&exp=${Number(origExp) + 60}&sig=${origSig}`,
      'http://localhost'
    );
    const res2 = createMockRes();
    await handlePosterProxyRequest({ req: { headers: {} }, res: res2, url: tamperedExpUrl, pluginCtx });
    assert.equal(res2.statusCode, 403);

    // Tampered sig
    const flippedSig = (origSig[0] === 'a' ? 'b' : 'a') + origSig.slice(1);
    const tamperedSigUrl = new URL(
      `/api/media-hub/poster?src=${origSrc}&exp=${origExp}&sig=${flippedSig}`,
      'http://localhost'
    );
    const res3 = createMockRes();
    await handlePosterProxyRequest({ req: { headers: {} }, res: res3, url: tamperedSigUrl, pluginCtx });
    assert.equal(res3.statusCode, 403);

    // Expired token (valid HMAC but exp in the past)
    const keyBuf = getOrCreatePosterHmacKey(baseDir);
    const pastExp = String(Math.floor(Date.now() / 1000) - 10);
    const expiredSig = crypto.createHmac('sha256', keyBuf).update(`${origSrc}.${pastExp}`).digest('hex');
    const expiredUrl = new URL(
      `/api/media-hub/poster?src=${origSrc}&exp=${pastExp}&sig=${expiredSig}`,
      'http://localhost'
    );
    const res4 = createMockRes();
    await handlePosterProxyRequest({ req: { headers: {} }, res: res4, url: expiredUrl, pluginCtx });
    assert.equal(res4.statusCode, 403);
    assert.equal(res4.json().reason, 'expired');
  });

  it('rejects path traversal (..), bare protocol URLs, and invalid sources even if signed manually', async () => {
    const { baseDir, pluginCtx } = createTempEnv();
    const keyBuf = getOrCreatePosterHmacKey(baseDir);
    const exp = String(Math.floor(Date.now() / 1000) + 3600);

    const maliciousPayloads = [
      'tmdb:w500/../../etc/passwd',
      'mp:/api/../../secret',
      'douban:http://127.0.0.1/admin',
      'tmdb:https://evil.example/a.jpg',
      'http:http://169.254.169.254/latest/meta-data',
      'emby:item1\r\nX-Injected: 1',
    ];

    for (const payload of maliciousPayloads) {
      const src = Buffer.from(payload, 'utf8').toString('base64url');
      const sig = crypto.createHmac('sha256', keyBuf).update(`${src}.${exp}`).digest('hex');
      const v = verifyPosterToken({ baseDir, src, exp, sig });
      assert.equal(v.ok, false, `Expected payload to be rejected: ${payload}`);

      const res = createMockRes();
      let fetched = false;
      await handlePosterProxyRequest({
        req: { headers: {} },
        res,
        url: new URL(`/api/media-hub/poster?src=${src}&exp=${exp}&sig=${sig}`, 'http://localhost'),
        pluginCtx,
        fetchImpl: async () => {
          fetched = true;
          return makeFakeFetchResponse();
        },
      });
      assert.equal(res.statusCode, 403);
      assert.equal(fetched, false);
    }
  });
});

describe('media-hub poster-proxy upstream security, headers & caching', () => {
  it('blocks SSRF redirects to 169.254.169.254 and 127.0.0.1 for public tmdb/douban sources', async () => {
    const { baseDir, pluginCtx } = createTempEnv();

    for (const [sourceKind, target, redirectTo] of [
      ['tmdb', 'w500/redirect_meta.jpg', 'http://169.254.169.254/latest/meta-data/'],
      ['douban', 'img2.doubanio.com/view/photo/p1.jpg', 'http://127.0.0.1:8080/internal'],
    ]) {
      const signed = signPosterUrl({ baseDir, sourceKind, target });
      const fetchedUrls = [];
      const res = createMockRes();
      await handlePosterProxyRequest({
        req: { headers: {} },
        res,
        url: new URL(signed, 'http://localhost'),
        pluginCtx,
        fetchImpl: async (url) => {
          fetchedUrls.push(url);
          return makeFakeFetchResponse({
            status: 302,
            headers: { location: redirectTo },
            url,
          });
        },
      });
      assert.equal(res.statusCode, 403);
      assert.equal(res.json().code, 'SSRF_BLOCKED');
      assert.equal(fetchedUrls.length, 1);
      assert.ok(!fetchedUrls.some((u) => u.includes('169.254.169.254') || u.includes('127.0.0.1')));
    }
  });

  it('injects Douban Referer header on upstream requests', async () => {
    const { baseDir, pluginCtx } = createTempEnv();
    const signed = signPosterUrl({
      baseDir,
      sourceKind: 'douban',
      target: 'img9.doubanio.com/view/photo/s_ratio_poster/public/p999.jpg',
    });

    let capturedHeaders = null;
    let capturedUrl = '';
    const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

    const res = createMockRes();
    await handlePosterProxyRequest({
      req: { headers: {} },
      res,
      url: new URL(signed, 'http://localhost'),
      pluginCtx,
      fetchImpl: async (url, init) => {
        capturedUrl = url;
        capturedHeaders = init.headers;
        return makeFakeFetchResponse({
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
          body: fakeJpg,
          url,
        });
      },
    });

    assert.equal(res.statusCode, 200);
    assert.equal(capturedUrl, 'https://img9.doubanio.com/view/photo/s_ratio_poster/public/p999.jpg');
    assert.equal(capturedHeaders.Referer, 'https://movie.douban.com/');
    assert.ok(String(capturedHeaders['User-Agent'] || '').includes('Mozilla/5.0'));
    assert.equal(res.headers['content-type'], 'image/jpeg');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['content-security-policy'], "default-src 'none'");
  });

  it('injects X-Emby-Token server-side and keeps Emby posterUrl free of api_key', async () => {
    const { baseDir, pluginCtx } = createTempEnv();
    const secretToken = 'emby-super-secret-token-987654';

    const signed = signPosterUrl({
      baseDir,
      sourceKind: 'emby',
      target: 'movieItem42',
    });
    assert.ok(!signed.includes(secretToken));
    assert.ok(!signed.toLowerCase().includes('api_key'));
    assert.ok(!signed.toLowerCase().includes('token'));

    let capturedUrl = '';
    let capturedHeaders = null;
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const res = createMockRes();
    await handlePosterProxyRequest({
      req: { headers: {} },
      res,
      url: new URL(signed, 'http://localhost'),
      pluginCtx,
      config: {
        emby: { baseUrl: 'http://192.168.1.50:8096', apiKeyRef: 'vault://emby_api' },
      },
      resolveSecret: async (ref) => (ref === 'vault://emby_api' ? secretToken : ''),
      fetchImpl: async (url, init) => {
        capturedUrl = url;
        capturedHeaders = init.headers;
        return makeFakeFetchResponse({
          status: 200,
          headers: { 'content-type': 'image/png' },
          body: fakePng,
          url,
        });
      },
    });

    assert.equal(res.statusCode, 200);
    assert.equal(
      capturedUrl,
      'http://192.168.1.50:8096/Items/movieItem42/Images/Primary?maxWidth=480&quality=85'
    );
    assert.ok(!capturedUrl.includes(secretToken));
    assert.equal(capturedHeaders['X-Emby-Token'], secretToken);
    assert.deepEqual(res.body, fakePng);
  });

  it('rejects image/svg+xml and text/html responses and falls back to placeholder SVG', async () => {
    const { baseDir, pluginCtx } = createTempEnv();

    for (const [idx, badMime] of ['image/svg+xml', 'text/html; charset=utf-8'].entries()) {
      const signed = signPosterUrl({
        baseDir,
        sourceKind: 'tmdb',
        target: `w500/bad_${idx}.jpg`,
      });
      const res = createMockRes();
      await handlePosterProxyRequest({
        req: { headers: {} },
        res,
        url: new URL(signed, 'http://localhost'),
        pluginCtx,
        fetchImpl: async () =>
          makeFakeFetchResponse({
            status: 200,
            headers: { 'content-type': badMime },
            body: '<svg><script>alert(1)</script></svg>',
          }),
      });
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['content-type'], 'image/svg+xml; charset=utf-8');
      assert.equal(res.headers['cache-control'], 'no-store');
      assert.equal(res.headers['content-security-policy'], "default-src 'none'");
      assert.equal(res.text(), PLACEHOLDER_POSTER_SVG);
      assert.ok(!res.text().includes('<script'));
    }
  });

  it('serves disk cache hits, returns 304 on If-None-Match, and evicts oldest entries by LRU', async () => {
    const { baseDir, db, pluginCtx } = createTempEnv();
    const signed = signPosterUrl({
      baseDir,
      sourceKind: 'tmdb',
      target: 'w500/cached_item.jpg',
    });
    const urlObj = new URL(signed, 'http://localhost');
    const imgBytes = Buffer.from('fake-webp-bytes-1234567890');
    let fetchCount = 0;

    // 1st request -> MISS -> writes disk cache
    const res1 = createMockRes();
    await handlePosterProxyRequest({
      req: { headers: {} },
      res: res1,
      url: urlObj,
      pluginCtx,
      fetchImpl: async () => {
        fetchCount += 1;
        return makeFakeFetchResponse({
          status: 200,
          headers: { 'content-type': 'image/webp' },
          body: imgBytes,
        });
      },
    });
    assert.equal(res1.statusCode, 200);
    assert.equal(fetchCount, 1);
    const etag = res1.headers.etag;
    assert.ok(etag);

    // 2nd request -> HIT from disk (no upstream fetch)
    const res2 = createMockRes();
    await handlePosterProxyRequest({
      req: { headers: {} },
      res: res2,
      url: urlObj,
      pluginCtx,
      fetchImpl: async () => {
        fetchCount += 1;
        throw new Error('Should not hit upstream on cache hit');
      },
    });
    assert.equal(res2.statusCode, 200);
    assert.equal(res2.headers['x-media-hub-poster-cache'], 'HIT');
    assert.equal(fetchCount, 1);
    assert.deepEqual(res2.body, imgBytes);

    // 3rd request with If-None-Match -> 304 Not Modified
    const res3 = createMockRes();
    await handlePosterProxyRequest({
      req: { headers: { 'if-none-match': etag } },
      res: res3,
      url: urlObj,
      pluginCtx,
      fetchImpl: async () => {
        throw new Error('Should not hit upstream on 304');
      },
    });
    assert.equal(res3.statusCode, 304);
    assert.equal(res3.headers.etag, etag);
    assert.equal(res3.body.length, 0);

    // LRU capacity eviction test
    const cacheDir = path.join(baseDir, 'poster-cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const hOld = crypto.createHash('sha256').update('old').digest('hex');
    const hMid = crypto.createHash('sha256').update('mid').digest('hex');
    const hNew = crypto.createHash('sha256').update('new').digest('hex');
    const now = Date.now();
    for (const [h, size, hitAt] of [
      [hOld, 500, now - 3000],
      [hMid, 500, now - 2000],
      [hNew, 500, now - 1000],
    ]) {
      fs.writeFileSync(path.join(cacheDir, `${h}.bin`), Buffer.alloc(size, 1));
      upsertPosterCacheMeta(db, {
        cacheHash: h,
        sourceKind: 'tmdb',
        mimeType: 'image/jpeg',
        byteSize: size,
        etag: `"${h.slice(0, 8)}"`,
        fetchedAt: now - 5000,
        lastHitAt: hitAt,
      });
    }

    const evictResult = evictPosterCacheLru(db, baseDir, { maxBytes: 1000, maxCount: 2 });
    assert.ok(evictResult.evictedCount >= 2);
    assert.equal(getPosterCacheMeta(db, hOld), null);
    assert.equal(fs.existsSync(path.join(cacheDir, `${hOld}.bin`)), false);
    assert.notEqual(getPosterCacheMeta(db, hNew), null);
    assert.equal(fs.existsSync(path.join(cacheDir, `${hNew}.bin`)), true);
  });
});

describe('media-hub store & adapters sanity checks', () => {
  it('enforces atomic watch task notification dedup, circuit breaker and short cache expiry', () => {
    const { db } = createTempEnv();

    // Short TTL cache
    setShortCache(db, 'k1', 'tmdb', { hello: 'world' }, 60_000);
    assert.deepEqual(getShortCache(db, 'k1'), { hello: 'world' });
    setShortCache(db, 'k_exp', 'tmdb', { expired: true }, 0);
    assert.equal(getShortCache(db, 'k_exp'), null);

    // Circuit breaker opens at 3 consecutive failures and resets on success
    recordEndpointFailure(db, 'emby', { error: 'timeout 1', circuitMs: 30_000 });
    assert.equal(isCircuitOpen(db, 'emby').open, false);
    recordEndpointFailure(db, 'emby', { error: 'timeout 2', circuitMs: 30_000 });
    assert.equal(isCircuitOpen(db, 'emby').open, false);
    recordEndpointFailure(db, 'emby', { error: 'timeout 3', circuitMs: 30_000 });
    assert.equal(isCircuitOpen(db, 'emby').open, true);
    assert.equal(getEndpointHealth(db, 'emby').consecutiveFailures, 3);
    recordEndpointSuccess(db, 'emby', { latencyMs: 42, protocolVersion: '4.8' });
    assert.equal(isCircuitOpen(db, 'emby').open, false);
    assert.equal(getEndpointHealth(db, 'emby').protocolVersion, '4.8');

    // Atomic watch task notification dedup
    upsertWatchTask(db, {
      taskKey: 'qb:hash1',
      tmdbId: '123',
      title: 'Dune',
      mediaType: 'movie',
      channel: 'telegram',
      currentState: 'downloading',
    });
    assert.equal(listActiveWatchTasks(db).length, 1);
    assert.equal(markWatchTaskNotified(db, 'qb:hash1', 'completed'), true);
    assert.equal(markWatchTaskNotified(db, 'qb:hash1', 'completed'), false);
    assert.equal(markWatchTaskNotified(db, 'qb:hash1', 'stalled'), true);
  });

  it('validates MoviePilot passkey stripping, qB auth fail-fast & v5 fallback, Emby specs, TMDB, OpenList & WebSearch', async () => {
    const { baseDir } = createTempEnv();

    // MoviePilot strips enclosure/page_url/passkey from cleanItems
    const mpRes = await searchMpTorrents({
      baseUrl: 'http://192.168.1.20:3000',
      tokenOrCreds: 'mp-api-key',
      tmdbId: '693134',
      qualityFilter: '4k',
      fetchImpl: async () =>
        makeFakeFetchResponse({
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify([
            {
              torrent_info: {
                site_name: 'MTeam',
                title: 'Dune.Part.Two.2024.2160p.UHD.BluRay.REMUX.DoVi.Atmos-Group',
                description: '中字 4K 原盘',
                size: 80 * 1024 ** 3,
                seeders: 120,
                peers: 5,
                downloadvolumefactor: 0,
                enclosure: 'https://pt.example.com/download.php?id=1&passkey=TOPSECRET999',
                page_url: 'https://pt.example.com/details.php?id=1&passkey=TOPSECRET999',
              },
            },
          ]),
        }),
    });
    assert.equal(mpRes.ok, true);
    assert.equal(mpRes.cleanItems.length, 1);
    assert.equal(mpRes.cleanItems[0].enclosure, undefined);
    assert.equal(mpRes.cleanItems[0].page_url, undefined);
    assert.ok(!JSON.stringify(mpRes.cleanItems).includes('TOPSECRET999'));
    assert.ok(mpRes.cleanItems[0].specs.includes('4K'));
    assert.ok(mpRes.cleanItems[0].specs.includes('REMUX'));
    assert.equal(mpRes.cleanItems[0].freeTag, 'Free');

    // qB fail-fast QB_AUTH_FAILED stops further login calls
    let qbLoginCalls = 0;
    const qbFail = createQbClient({
      baseUrl: 'http://192.168.1.30:8080',
      username: 'admin',
      password: 'wrong',
      fetchImpl: async () => {
        qbLoginCalls += 1;
        return makeFakeFetchResponse({ status: 200, body: 'Fails.' });
      },
    });
    await assert.rejects(() => qbFail.getTransferInfo(), (err) => err.code === 'QB_AUTH_FAILED');
    await assert.rejects(() => qbFail.getTransferInfo(), (err) => err.code === 'QB_AUTH_FAILED');
    assert.equal(qbLoginCalls, 1);

    // qB v4/v5 pause -> stop fallback
    const qbCalls = [];
    const qbOk = createQbClient({
      baseUrl: 'http://192.168.1.31:8080',
      username: 'admin',
      password: 'good',
      fetchImpl: async (url) => {
        qbCalls.push(url);
        if (url.endsWith('/api/v2/auth/login')) {
          return makeFakeFetchResponse({
            status: 200,
            headers: { 'set-cookie': 'SID=abc123session; HttpOnly; Path=/' },
            body: 'Ok.',
          });
        }
        if (url.endsWith('/api/v2/torrents/pause')) {
          return makeFakeFetchResponse({ status: 404, body: 'Not Found' });
        }
        if (url.endsWith('/api/v2/torrents/stop')) {
          return makeFakeFetchResponse({ status: 200, body: '' });
        }
        return makeFakeFetchResponse({ status: 200, body: 'v5.0.1' });
      },
    });
    const pauseRes = await qbOk.pauseTorrents(['deadbeef']);
    assert.equal(pauseRes.ok, true);
    assert.equal(pauseRes.endpointUsed, '/api/v2/torrents/stop');

    // Emby stream specs & signed poster URL
    const embyRes = await searchEmbyItems({
      baseUrl: 'http://192.168.1.40:8096',
      apiKey: 'secret-emby-key',
      query: 'Dune',
      baseDir,
      fetchImpl: async (url, init) => {
        assert.equal(init.headers['X-Emby-Token'], 'secret-emby-key');
        assert.ok(!url.includes('secret-emby-key'));
        return makeFakeFetchResponse({
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            TotalRecordCount: 1,
            Items: [
              {
                Id: 'emby99',
                Name: '沙丘2',
                Type: 'Movie',
                ProductionYear: 2024,
                ProviderIds: { Tmdb: '693134' },
                MediaSources: [
                  {
                    Size: 64 * 1024 ** 3,
                    MediaStreams: [
                      { Type: 'Video', Width: 3840, Height: 2160, VideoRangeType: 'DOVI' },
                      { Type: 'Audio', DisplayTitle: 'English TrueHD Atmos 7.1' },
                    ],
                  },
                ],
              },
            ],
          }),
        });
      },
    });
    assert.equal(embyRes.ok, true);
    assert.equal(embyRes.items[0].resolution, '4K');
    assert.equal(embyRes.items[0].hdr, 'DoVi');
    assert.equal(embyRes.items[0].audio, 'TrueHD Atmos');
    assert.ok(embyRes.items[0].posterUrl.startsWith('/api/media-hub/poster?'));
    assert.ok(!embyRes.items[0].posterUrl.includes('secret-emby-key'));

    // TMDB missing key returns missingSecrets
    const tmdbNoKey = await discoverMedia({ query: '沙丘' });
    assert.equal(tmdbNoKey.ok, false);
    assert.deepEqual(tmdbNoKey.missingSecrets, ['tmdb_api']);

    // WebSearch L0 fallback includes l2DshHint
    const wsL0 = await searchMediaWeb({
      query: '沙丘2',
      intent: 'version',
      provider: 'auto',
      fetchImpl: async () => makeFakeFetchResponse({ status: 500, body: 'err' }),
    });
    assert.equal(wsL0.ok, true);
    assert.equal(wsL0.tierUsed, 'L0');
    assert.ok(wsL0.l2DshHint.includes('12 号机'));

    // OpenList search
    const olRes = await searchOpenList({
      baseUrl: 'http://192.168.1.60:5244',
      token: 'ol-tok',
      query: 'Dune',
      fetchImpl: async () =>
        makeFakeFetchResponse({
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            code: 200,
            message: 'success',
            data: {
              total: 1,
              content: [
                {
                  parent: '/115/Movies',
                  name: 'Dune.Part.Two.2024.2160p.REMUX.DoVi.mkv',
                  is_dir: false,
                  size: 72 * 1024 ** 3,
                },
              ],
            },
          }),
        }),
    });
    assert.equal(olRes.ok, true);
    assert.equal(olRes.items[0].path, '/115/Movies/Dune.Part.Two.2024.2160p.REMUX.DoVi.mkv');
    assert.ok(olRes.items[0].specs.includes('4K'));
    assert.ok(olRes.items[0].specs.includes('DoVi'));
  });
});
