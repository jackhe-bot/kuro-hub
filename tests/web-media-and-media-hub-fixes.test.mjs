import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { sanitizeGenUiBlocks } from '../server/lib/gen-ui.mjs';
import { signWebImageUrl, verifyPosterToken } from '../plugins/media-hub/server/poster-proxy.mjs';
import { detectVideoInfo } from '../plugins/media-hub/server/adapters/web-search.mjs';
import { renderGenUiBlocksHtml } from '../public/js/gen-ui.js';

test('WebSearch video detection handles Bilibili, YouTube, and direct MP4 safely', () => {
  const bili = detectVideoInfo('https://www.bilibili.com/video/BV1xx411c7mD/?spm_id_from=333');
  assert.equal(bili.platform, 'bilibili');
  assert.equal(bili.videoId, 'BV1xx411c7mD');
  assert.match(bili.embedUrl, /^https:\/\/player\.bilibili\.com\/player\.html\?bvid=BV1xx411c7mD/);

  const yt = detectVideoInfo('https://youtu.be/dQw4w9WgXcQ');
  assert.equal(yt.platform, 'youtube');
  assert.equal(yt.videoId, 'dQw4w9WgXcQ');
  assert.equal(yt.embedUrl, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');

  const mp4 = detectVideoInfo('https://cdn.example.com/trailer.mp4');
  assert.equal(mp4.platform, 'direct');
  assert.equal(mp4.embedUrl, 'https://cdn.example.com/trailer.mp4');
});

test('signWebImageUrl signs public HTTPS URLs and blocks private/HTTP/SSRF URLs', () => {
  const signed = signWebImageUrl({ imageUrl: 'https://image.tmdb.org/t/p/w780/abc123.jpg' });
  assert.ok(signed.startsWith('/api/media-hub/poster?src='));
  const u = new URL('http://localhost' + signed);
  const verified = verifyPosterToken({
    src: u.searchParams.get('src'),
    exp: u.searchParams.get('exp'),
    sig: u.searchParams.get('sig'),
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.sourceKind, 'web');

  assert.equal(signWebImageUrl({ imageUrl: 'http://192.168.1.10/secret.png' }), '');
  assert.equal(signWebImageUrl({ imageUrl: 'https://127.0.0.1/secret.png' }), '');
  assert.equal(signWebImageUrl({ imageUrl: 'https://169.254.169.254/latest/meta-data/' }), '');
  assert.equal(signWebImageUrl({ imageUrl: 'javascript:alert(1)' }), '');
});

test('GenUI web_media sanitization & HTML rendering (Doubao-style images + videos, CSP safe)', () => {
  const blocks = sanitizeGenUiBlocks([
    {
      type: 'web_media',
      title: '相关图文与视频',
      images: [
        {
          url: 'https://image.tmdb.org/t/p/w780/poster.jpg',
          proxyUrl: '/api/media-hub/poster?src=abc&exp=9999999999&sig=00',
          title: '沙丘2 剧照',
          source: 'themoviedb.org',
          sourceUrl: 'https://www.themoviedb.org/movie/693134',
        },
        {
          url: 'javascript:alert(1)',
          title: 'XSS',
        },
      ],
      videos: [
        {
          url: 'https://www.bilibili.com/video/BV1xx411c7mD',
          embedUrl: 'https://player.bilibili.com/player.html?bvid=BV1xx411c7mD&high_quality=1&autoplay=0',
          platform: 'bilibili',
          videoId: 'BV1xx411c7mD',
          title: '4K 蓝光画质对比评测',
          thumbnail: 'https://i0.hdslb.com/bfs/archive/test.jpg',
          duration: '08:15',
          source: 'bilibili.com',
        },
        {
          url: 'https://evil.example/video',
          embedUrl: 'https://evil.example/embed',
          platform: 'web',
          title: 'Non-allowlisted embed stripped',
        },
      ],
    },
  ]);

  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'web_media');
  assert.equal(blocks[0].images.length, 1);
  assert.equal(blocks[0].videos.length, 2);
  assert.ok(!blocks[0].videos[1].embedUrl, 'Non-allowlisted embedUrl must be stripped');

  const html = renderGenUiBlocksHtml(blocks);
  assert.ok(html.includes('gui-block-web-media'));
  assert.ok(html.includes('gui-wm-img-card'));
  assert.ok(html.includes('gui-wm-vid-card'));
  assert.ok(html.includes('data-gui-wm-play'));
  assert.ok(!html.includes('onclick='), 'Must be CSP-safe with zero inline onclick');
  assert.ok(!html.includes('onerror='), 'Must be CSP-safe with zero inline onerror');
});

test('Media Hub & App route-switch + SSE final + CSP security headers contracts', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const httpUtils = fs.readFileSync(path.join(root, 'server/http-utils.mjs'), 'utf8');
  const appJs = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
  const homeJs = fs.readFileSync(path.join(root, 'public/js/views/home.js'), 'utf8');
  const mhView = fs.readFileSync(path.join(root, 'plugins/media-hub/public/view.js'), 'utf8');
  const mhEngine = fs.readFileSync(path.join(root, 'plugins/media-hub/server/chat-engine.mjs'), 'utf8');

  assert.ok(httpUtils.includes('https://player.bilibili.com'));
  assert.ok(httpUtils.includes('https://www.youtube-nocookie.com'));
  assert.ok(appJs.includes('currentMountAbortController'));
  assert.ok(homeJs.includes('ctx?.signal?.aborted'));
  assert.match(mhView, /safePayload\.assistantMessage\s*\|\|\s*[\s\S]*safePayload\.message/);
  assert.ok(mhEngine.includes('assistantMessage,'));
});
