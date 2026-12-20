import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createAssetVersionCache,
  loadAssetManifest,
  rewriteHtmlAssetVersions,
} from '../core/server/asset-manifest.mjs';
import { buildAssetManifest, computeContentHash } from '../scripts/build-assets.mjs';
import {
  FenwickHeightIndex,
  computeVisibleRange,
} from '../public/js/components/virtual-list.js';
import { createApp } from '../server/index.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'kuro-frontend-infra-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256Short(text) {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex').slice(0, 8);
}

describe('Asset manifest builder & HTML cache-buster rewriter', () => {
  test('buildAssetManifest scans target extensions deterministically and writes valid JSON', () => {
    const tmpDir = makeTempDir();
    try {
      const pubDir = path.join(tmpDir, 'public');
      fs.mkdirSync(path.join(pubDir, 'js', 'components'), { recursive: true });
      fs.mkdirSync(path.join(pubDir, 'styles'), { recursive: true });
      fs.mkdirSync(path.join(pubDir, '.hidden'), { recursive: true });

      const files = {
        'js/app.js': 'export const version = 1;\n',
        'js/pve-live-dom.mjs': 'export function noop() {}\n',
        'js/components/virtual-list.js': 'export const vl = true;\n',
        'styles/ios-glass.css': '.glass { backdrop-filter: blur(18px); }\n',
        'favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n',
        'manifest.webmanifest': '{"name":"Kuro Hub"}\n',
        // Ignored files (non-target extensions or dotfiles)
        'favicon-32.png': 'PNGDATA',
        'index.html': '<!doctype html>',
        '.hidden/secret.js': 'should-not-be-indexed',
        '.env.js': 'should-not-be-indexed',
      };

      for (const [rel, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(pubDir, rel), content, 'utf8');
      }

      const res1 = buildAssetManifest({ publicDir: pubDir, generatedAt: '2026-12-13T00:00:00.000Z' });
      const res2 = buildAssetManifest({ publicDir: pubDir, generatedAt: '2026-12-13T00:00:00.000Z' });

      assert.equal(res1.manifest.totalFiles, 6);
      assert.deepEqual(res1.manifest, res2.manifest, 'Manifest generation must be deterministic');
      assert.deepEqual(Object.keys(res1.manifest.assets), [
        '/favicon.svg',
        '/js/app.js',
        '/js/components/virtual-list.js',
        '/js/pve-live-dom.mjs',
        '/manifest.webmanifest',
        '/styles/ios-glass.css',
      ]);

      assert.equal(res1.manifest.assets['/js/app.js'], sha256Short(files['js/app.js']));
      assert.equal(res1.manifest.assets['/styles/ios-glass.css'], sha256Short(files['styles/ios-glass.css']));
      assert.equal(res1.manifest.assets['/favicon.svg'], sha256Short(files['favicon.svg']));
      assert.equal(res1.manifest.assets['/manifest.webmanifest'], sha256Short(files['manifest.webmanifest']));
      assert.equal(res1.manifest.assets['/favicon-32.png'], undefined);
      assert.equal(res1.manifest.assets['/index.html'], undefined);

      // Verify persisted file loads cleanly via loadAssetManifest
      const loaded = loadAssetManifest(pubDir);
      assert.ok(loaded);
      assert.equal(loaded.totalFiles, 6);
      assert.equal(loaded.assets['/styles/ios-glass.css'], computeContentHash(files['styles/ios-glass.css']));

      // Modifying a single asset changes only that asset's hash
      fs.writeFileSync(path.join(pubDir, 'styles/ios-glass.css'), '.glass { backdrop-filter: blur(24px); }\n', 'utf8');
      const res3 = buildAssetManifest({ publicDir: pubDir });
      assert.notEqual(res3.manifest.assets['/styles/ios-glass.css'], res1.manifest.assets['/styles/ios-glass.css']);
      assert.equal(res3.manifest.assets['/js/app.js'], res1.manifest.assets['/js/app.js']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('CLI scripts/build-assets.mjs generates manifest for custom --public-dir', () => {
    const tmpDir = makeTempDir();
    try {
      const pubDir = path.join(tmpDir, 'pub');
      fs.mkdirSync(path.join(pubDir, 'styles'), { recursive: true });
      fs.writeFileSync(path.join(pubDir, 'styles/ios-glass.css'), 'body { color: #fff; }\n', 'utf8');

      const out = execFileSync(
        process.execPath,
        [path.join(REPO_ROOT, 'scripts/build-assets.mjs'), '--public-dir', pubDir],
        { encoding: 'utf8' }
      );
      assert.match(out, /\[build-assets\] Generated .* 1 files \(\.css:1\)/);

      const loaded = loadAssetManifest(pubDir);
      assert.ok(loaded);
      assert.equal(loaded.totalFiles, 1);
      assert.equal(loaded.assets['/styles/ios-glass.css'], sha256Short('body { color: #fff; }\n'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('rewriteHtmlAssetVersions replaces hardcoded ?v=20261213v160 with real content hash and preserves external URLs', () => {
    const cssHash = sha256Short('.ios-glass-test {}');
    const appHash = sha256Short('console.log("kuro");');
    const favHash = sha256Short('<svg/>');
    const manifestHash = sha256Short('{"name":"Kuro"}');
    const tokensHash = sha256Short(':root { --bg: #000; }');

    const manifest = {
      generatedAt: '2026-12-13T16:45:00.000Z',
      totalFiles: 5,
      assets: {
        '/styles/ios-glass.css': cssHash,
        '/styles/tokens.css': tokensHash,
        '/js/app.js': appHash,
        '/favicon.svg': favHash,
        '/manifest.webmanifest': manifestHash,
      },
    };

    const sampleHtml = [
      '<!DOCTYPE html>',
      '<html><head>',
      '  <link rel="icon" type="image/svg+xml" href="/favicon.svg?v=20261205v12">',
      '  <link rel="icon" type="image/png" href="/favicon-32.png?v=20261205v12">',
      '  <link rel="manifest" href="/manifest.webmanifest?v=20261205v12">',
      '  <link href="https://fonts.loli.net/css2?family=Inter:wght@400;600&v=20261213v160" rel="stylesheet">',
      '  <link rel="stylesheet" href="https://s1.hdslb.com/bfs/static/jinkela/long/font/regular.css">',
      '  <script src="//cdn.example.com/js/app.js?v=20261213v160"></script>',
      '  <link rel="stylesheet" href="/styles/tokens.css">',
      '  <link rel="stylesheet" href="/styles/ios-glass.css?v=20261213v160">',
      '  <link rel="stylesheet" href="/styles/ios-glass.css?theme=dark&v=20261213v160#glass">',
      '  <script type="module" src="/js/app.js?v=20261213v159"></script>',
      '</head><body></body></html>',
    ].join('\n');

    const rewritten = rewriteHtmlAssetVersions(sampleHtml, manifest);

    // Local manifest assets rewritten to exact content hashes
    assert.ok(rewritten.includes(`href="/styles/ios-glass.css?v=${cssHash}"`));
    assert.ok(rewritten.includes(`href="/styles/ios-glass.css?theme=dark&v=${cssHash}#glass"`));
    assert.ok(rewritten.includes(`href="/styles/tokens.css?v=${tokensHash}"`));
    assert.ok(rewritten.includes(`src="/js/app.js?v=${appHash}"`));
    assert.ok(rewritten.includes(`href="/favicon.svg?v=${favHash}"`));
    assert.ok(rewritten.includes(`href="/manifest.webmanifest?v=${manifestHash}"`));

    // Hardcoded old version gone on manifest-backed local assets
    assert.ok(!rewritten.includes('/styles/ios-glass.css?v=20261213v160'));
    assert.ok(!rewritten.includes('/js/app.js?v=20261213v159'));

    // External CDN URLs and non-manifest assets preserved verbatim
    assert.ok(
      rewritten.includes('href="https://fonts.loli.net/css2?family=Inter:wght@400;600&v=20261213v160"'),
      'External HTTPS CDN URL must remain untouched'
    );
    assert.ok(
      rewritten.includes('href="https://s1.hdslb.com/bfs/static/jinkela/long/font/regular.css"'),
      'External font stylesheet URL must remain untouched'
    );
    assert.ok(
      rewritten.includes('src="//cdn.example.com/js/app.js?v=20261213v160"'),
      'Protocol-relative CDN URL must remain untouched'
    );
    assert.ok(
      rewritten.includes('href="/favicon-32.png?v=20261205v12"'),
      'Non-manifest PNG asset must remain untouched'
    );

    // Null/missing manifest returns original HTML untouched
    assert.equal(rewriteHtmlAssetVersions(sampleHtml, null), sampleHtml);
    assert.equal(rewriteHtmlAssetVersions(sampleHtml, undefined), sampleHtml);
  });

  test('createAssetVersionCache tracks absent, added, updated, and deleted manifests cleanly', () => {
    const tmpDir = makeTempDir();
    try {
      const cache = createAssetVersionCache(tmpDir);
      assert.equal(cache.get(), null);
      assert.equal(cache.rewriteHtml('<script src="/js/app.js?v=old"></script>'), '<script src="/js/app.js?v=old"></script>');

      const manifestPath = path.join(tmpDir, 'asset-manifest.json');
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({ generatedAt: '2026-12-13T00:00:00Z', totalFiles: 1, assets: { '/js/app.js': '1111aaaa' } }),
        'utf8'
      );
      assert.equal(cache.get()?.assets['/js/app.js'], '1111aaaa');
      assert.equal(cache.rewriteHtml('<script src="/js/app.js?v=old"></script>'), '<script src="/js/app.js?v=1111aaaa"></script>');

      // Update manifest (change size/mtime)
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          generatedAt: '2026-12-13T00:01:00Z',
          totalFiles: 2,
          assets: { '/js/app.js': '2222bbbb', '/styles/app.css': '3333cccc' },
        }),
        'utf8'
      );
      assert.equal(cache.get()?.assets['/js/app.js'], '2222bbbb');

      // Delete manifest -> falls back cleanly to null
      fs.unlinkSync(manifestPath);
      assert.equal(cache.get(), null);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('server/index.mjs serves index.html & share.html with rewritten asset hashes and intact no-cache/security headers', async () => {
    const tmpDir = makeTempDir('kuro-server-manifest-');
    const app = createApp({
      skipDotEnv: true,
      HOST: '127.0.0.1',
      PORT: 0,
      DATA_DIR: tmpDir,
      DEMO_MODE: 'true',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'TestPassword123!',
      ENABLE_SCHEDULER: 'false',
      DSH_API_TOKEN: '',
      webDistDir: '',
    });

    const { port } = await app.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const manifest = loadAssetManifest(app.config.publicDir);

      const indexRes = await fetch(`${baseUrl}/`);
      assert.equal(indexRes.status, 200);
      assert.equal(indexRes.headers.get('cache-control'), 'no-cache, no-store, must-revalidate');
      assert.equal(indexRes.headers.get('pragma'), 'no-cache');
      assert.equal(indexRes.headers.get('expires'), '0');
      assert.equal(indexRes.headers.get('x-frame-options'), 'DENY');
      assert.ok((indexRes.headers.get('content-security-policy') || '').includes("script-src 'self'"));

      const indexHtml = await indexRes.text();
      assert.ok(indexHtml.includes('https://fonts.loli.net/css2'), 'External fonts CDN preserved');
      if (manifest) {
        assert.ok(
          indexHtml.includes(`/js/app.js?v=${manifest.assets['/js/app.js']}`),
          'index.html /js/app.js should use manifest content hash'
        );
        assert.ok(
          indexHtml.includes(`/styles/ios-glass.css?v=${manifest.assets['/styles/ios-glass.css']}`),
          'index.html /styles/ios-glass.css should use manifest content hash'
        );
      }

      const shareRes = await fetch(`${baseUrl}/share/demo-token`);
      assert.equal(shareRes.status, 200);
      assert.equal(shareRes.headers.get('cache-control'), 'no-cache, no-store, must-revalidate');
      assert.equal(shareRes.headers.get('pragma'), 'no-cache');
      assert.equal(shareRes.headers.get('expires'), '0');
      const shareHtml = await shareRes.text();
      if (manifest) {
        assert.ok(
          shareHtml.includes(`/js/share.js?v=${manifest.assets['/js/share.js']}`),
          'share.html /js/share.js should use manifest content hash'
        );
      }
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Virtual list computeVisibleRange & FenwickHeightIndex', () => {
  test('handles empty list cleanly', () => {
    const r = computeVisibleRange([], 0, 0, 600, 6);
    assert.deepEqual(r, {
      start: 0,
      end: 0,
      startIndex: 0,
      endIndex: -1,
      visibleStart: 0,
      visibleEnd: -1,
      offsetTop: 0,
      offsetBottom: 0,
      totalHeight: 0,
    });
  });

  test('computes exact visible slice and spacers when scrolled mid-way across variable-height rows', () => {
    // Variable row heights: 10 rows
    const heights = [60, 120, 80, 200, 90, 110, 150, 70, 100, 140];
    // Offsets: [0, 60, 180, 260, 460, 550, 660, 810, 880, 980], total = 1120
    const idx = new FenwickHeightIndex(heights);
    const offsets = idx.getOffsets();
    assert.equal(idx.totalHeight, 1120);

    // Viewport [270, 620) intersects rows 3 ([260,460)), 4 ([460,550)), 5 ([550,660))
    const r = computeVisibleRange(offsets, idx.totalHeight, 270, 350, 1);
    assert.equal(r.visibleStart, 3);
    assert.equal(r.visibleEnd, 5);
    assert.equal(r.start, 2);
    assert.equal(r.end, 7);
    assert.equal(r.startIndex, 2);
    assert.equal(r.endIndex, 6);
    assert.equal(r.offsetTop, 180); // offsets[2]
    assert.equal(r.offsetBottom, 1120 - 810); // total - offsets[7] = 310

    // Spacer + rendered slice height must equal totalHeight exactly
    let renderedHeight = 0;
    for (let i = r.start; i < r.end; i += 1) renderedHeight += heights[i];
    assert.equal(r.offsetTop + renderedHeight + r.offsetBottom, idx.totalHeight);
  });

  test('clamps overscan cleanly at top, bottom, and when overscan exceeds list length', () => {
    const heights = [100, 100, 100, 100, 100]; // total = 500
    const offsets = [0, 100, 200, 300, 400];

    // At top with overscan=6 -> start clamped to 0, end clamped to 5
    const top = computeVisibleRange(offsets, 500, 0, 180, 6);
    assert.equal(top.visibleStart, 0);
    assert.equal(top.visibleEnd, 1);
    assert.equal(top.start, 0);
    assert.equal(top.end, 5);
    assert.equal(top.offsetTop, 0);
    assert.equal(top.offsetBottom, 0);

    // Overscan = 0 at exact boundary scrollTop=100, viewport=200 -> only rows [1, 3)
    const exact = computeVisibleRange(offsets, 500, 100, 200, 0);
    assert.equal(exact.visibleStart, 1);
    assert.equal(exact.visibleEnd, 2);
    assert.equal(exact.start, 1);
    assert.equal(exact.end, 3);
    assert.equal(exact.offsetTop, 100);
    assert.equal(exact.offsetBottom, 200);
  });

  test('handles bottom scroll and iPad Safari elastic overscroll without blanking viewport', () => {
    const heights = Array.from({ length: 50 }, (_, i) => 50 + (i % 4) * 25);
    const idx = new FenwickHeightIndex(heights);
    const offsets = idx.getOffsets();
    const total = idx.totalHeight;
    const viewport = 400;

    // Exact bottom scroll
    const bottom = computeVisibleRange(offsets, total, total - viewport, viewport, 4);
    assert.equal(bottom.visibleEnd, 49);
    assert.equal(bottom.end, 50);
    assert.equal(bottom.endIndex, 49);
    assert.equal(bottom.offsetBottom, 0);

    // Elastic past-bottom overscroll (e.g. Safari rubber-band +120px)
    const pastBottom = computeVisibleRange(offsets, total, total - viewport + 120, viewport, 4);
    assert.deepEqual(pastBottom, bottom, 'Past-bottom Safari overscroll must keep bottom items mounted');

    // Elastic negative top overscroll (e.g. Safari pull-to-refresh -80px)
    const top = computeVisibleRange(offsets, total, 0, viewport, 4);
    const negTop = computeVisibleRange(offsets, total, -80, viewport, 4);
    assert.deepEqual(negTop, top, 'Negative Safari overscroll must keep top items mounted');
  });

  test('FenwickHeightIndex maintains exact prefix sums across dynamic height updates and appends', () => {
    const idx = new FenwickHeightIndex([80, 100, 120]);
    assert.equal(idx.offsetOf(0), 0);
    assert.equal(idx.offsetOf(1), 80);
    assert.equal(idx.offsetOf(2), 180);
    assert.equal(idx.offsetOf(3), 300);

    // Simulate ResizeObserver measuring row 1 taller (100 -> 175)
    const delta = idx.setHeight(1, 175);
    assert.equal(delta, 75);
    assert.equal(idx.totalHeight, 375);
    assert.equal(idx.offsetOf(2), 255);
    assert.equal(idx.offsetOf(3), 375);

    // Append 25 items (forces backing capacity growth)
    const extra = Array.from({ length: 25 }, () => 60);
    idx.append(extra);
    assert.equal(idx.length, 28);
    assert.equal(idx.totalHeight, 375 + 25 * 60);
    assert.equal(idx.offsetOf(27), 375 + 24 * 60);

    const offsets = idx.getOffsets();
    assert.equal(offsets.length, 28);
    assert.equal(offsets[2], 255);
    assert.equal(offsets[27], 375 + 24 * 60);
  });
});
