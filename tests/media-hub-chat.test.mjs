import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';

import {
  ensureMediaHubSchema,
  getChatSession,
  listChatMessages,
  listChatSessions,
} from '../plugins/media-hub/server/store.mjs';
import {
  executeConfirmedMediaAction,
  resolveAutoModelTarget,
  runMediaChatTurn,
} from '../plugins/media-hub/server/chat-engine.mjs';
import { handleMediaHubRoutes } from '../plugins/media-hub/server/routes.mjs';

function makeMockFetchResponse({ status = 200, body = '', headers = {} } = {}) {
  const hdrs = new Headers(headers);
  const textBody = typeof body === 'string' ? body : JSON.stringify(body);
  if (typeof body !== 'string' && !hdrs.has('content-type')) {
    hdrs.set('content-type', 'application/json');
  }
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: hdrs,
    async text() {
      return textBody;
    },
    async json() {
      return JSON.parse(textBody);
    },
    async arrayBuffer() {
      return Buffer.from(textBody, 'utf8');
    },
  };
}

function createTestPluginCtx({ config = {}, secrets = {} } = {}) {
  const db = new DatabaseSync(':memory:');
  ensureMediaHubSchema(db);
  const secretStore = new Map(
    Object.entries({
      tmdb_api: 'tmdb-test-v3-key',
      media_mp_token: 'mp-test-token-secret',
      media_qb_password: 'qb-test-password',
      media_emby_api_key: 'emby-test-api-key',
      media_openlist_token: 'ol-test-token',
      ...secrets,
    })
  );
  const vault = {
    resolveSecretRef(ref) {
      const k = String(ref || '').replace(/^vault:\/\//i, '');
      return secretStore.get(k) || '';
    },
    storeSystemSecret(key, val) {
      secretStore.set(key, String(val));
      return `vault://${key}`;
    },
    deleteSystemSecret(key) {
      return secretStore.delete(key);
    },
  };

  let curConfig = {
    mpUrl: 'http://192.168.1.50:3000',
    qbUrl: 'http://192.168.1.50:8080',
    qbUsername: 'admin',
    embyUrl: 'http://192.168.1.50:8096',
    openlistUrl: 'http://192.168.1.50:5244',
    webSearchProvider: 'auto',
    searxngUrl: '',
    webSearchCustomUrl: '',
    ...config,
  };

  return {
    pluginId: 'media-hub',
    pluginDb: db,
    config: curConfig,
    getConfig: () => curConfig,
    setConfig: (next) => {
      curConfig = { ...curConfig, ...next };
    },
    storage: { baseDir: '' },
    vault,
    resolveSecret: (ref) => vault.resolveSecretRef(ref),
  };
}

function createMockMediaFetch({ onMpDownload } = {}) {
  return async (url, init = {}) => {
    const u = String(url);

    // TMDB multi / movie search
    if (u.includes('api.themoviedb.org/3/search/')) {
      return makeMockFetchResponse({
        status: 200,
        body: {
          results: [
            {
              id: 693134,
              media_type: 'movie',
              title: '沙丘2',
              original_title: 'Dune: Part Two',
              release_date: '2024-02-27',
              vote_average: 8.3,
              overview: '保罗·厄崔迪与弗雷曼人联手反击哈克南家族的史诗科幻巨制。',
              poster_path: '/1pdfLvkbY9ohJlCjQH2CZjjYVvJ.jpg',
            },
          ],
        },
      });
    }

    // Douban suggest (optional best-effort)
    if (u.includes('douban.com')) {
      return makeMockFetchResponse({ status: 200, body: [] });
    }

    // Emby search items
    if (u.includes('192.168.1.50:8096/Items')) {
      return makeMockFetchResponse({
        status: 200,
        body: {
          Items: [
            {
              Id: 'emby-dune2',
              Name: '沙丘2',
              Type: 'Movie',
              ProductionYear: 2024,
              ProviderIds: { Tmdb: '693134' },
              ImageTags: { Primary: 'tag-dune2' },
              MediaSources: [
                {
                  Size: 28 * 1024 ** 3,
                  MediaStreams: [
                    { Type: 'Video', Width: 3840, Height: 2160, VideoRange: 'HDR', Codec: 'hevc' },
                    { Type: 'Audio', Codec: 'truehd' },
                  ],
                },
              ],
            },
          ],
        },
      });
    }

    // MoviePilot endpoints
    if (u.includes('192.168.1.50:3000/api/v1/subscribe')) {
      return makeMockFetchResponse({ status: 200, body: [] });
    }
    if (u.includes('192.168.1.50:3000/api/v1/history/transfer')) {
      return makeMockFetchResponse({ status: 200, body: { list: [] } });
    }
    if (u.includes('192.168.1.50:3000/api/v1/search/')) {
      return makeMockFetchResponse({
        status: 200,
        body: [
          {
            torrent_info: {
              site_name: 'MTeam',
              title: 'Dune.Part.Two.2024.2160p.UHD.BluRay.Remux.DoVi.HDR10.TrueHD.Atmos-GROUP',
              size: 64 * 1024 ** 3,
              seeders: 186,
              peers: 12,
              downloadvolumefactor: 0,
              uploadvolumefactor: 2,
              enclosure: 'https://pt.example.com/download.php?id=999&passkey=SUPER_SECRET_PASSKEY_999',
            },
            meta_info: {
              resource_pix: '2160p',
              resource_type: 'Remux',
              effect: 'DoVi',
            },
          },
          {
            torrent_info: {
              site_name: 'HDSky',
              title: 'Dune.Part.Two.2024.1080p.BluRay.x264.DTS-HD.MA-HD',
              size: 16 * 1024 ** 3,
              seeders: 45,
              peers: 3,
              downloadvolumefactor: 1,
              uploadvolumefactor: 1,
              enclosure: 'https://pt2.example.com/dl.php?id=100&passkey=ANOTHER_SECRET_KEY',
            },
            meta_info: {
              resource_pix: '1080p',
              resource_type: 'BluRay',
            },
          },
        ],
      });
    }
    if (u.includes('192.168.1.50:3000/api/v1/download')) {
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
      if (typeof onMpDownload === 'function') {
        onMpDownload(parsedBody);
      }
      return makeMockFetchResponse({
        status: 200,
        body: { success: true, data: { download_id: 'mp-dl-dune2-001' } },
      });
    }

    // qBittorrent login & torrents
    if (u.includes('192.168.1.50:8080/api/v2/auth/login')) {
      return makeMockFetchResponse({
        status: 200,
        body: 'Ok.',
        headers: { 'set-cookie': 'SID=mock-qb-sid; Path=/' },
      });
    }
    if (u.includes('192.168.1.50:8080/api/v2/torrents/info')) {
      return makeMockFetchResponse({ status: 200, body: [] });
    }

    // OpenList search
    if (u.includes('192.168.1.50:5244/api/fs/search')) {
      return makeMockFetchResponse({ status: 200, body: { code: 200, data: { content: [] } } });
    }

    return makeMockFetchResponse({ status: 404, body: { error: `Unexpected mock URL: ${u}` } });
  };
}

function createMockReqRes({ method = 'GET', url = '/api/media-hub/chat/sessions', body = null, headers = {} } = {}) {
  const chunksIn =
    body !== null && body !== undefined
      ? [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')]
      : [];
  const req = Readable.from(chunksIn);
  req.method = method;
  req.url = url;
  req.headers = {
    'content-type': 'application/json',
    ...headers,
  };

  let statusCode = 200;
  let responseHeaders = {};
  const chunks = [];
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  const res = {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    writeHead(code, hdrs = {}) {
      statusCode = code;
      responseHeaders = { ...responseHeaders, ...hdrs };
      this.headersSent = true;
      return this;
    },
    setHeader(k, v) {
      responseHeaders[String(k).toLowerCase()] = v;
    },
    write(chunk) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      return true;
    },
    end(chunk) {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      }
      this.writableEnded = true;
      resolveDone();
    },
  };

  return {
    req,
    res,
    done,
    getStatus: () => statusCode,
    getHeaders: () => responseHeaders,
    getRawText: () => Buffer.concat(chunks).toString('utf8'),
    getJson: () => JSON.parse(Buffer.concat(chunks).toString('utf8')),
  };
}

function parseSseFrames(rawText) {
  const frames = [];
  const blocks = String(rawText || '').split(/\r?\n\r?\n/);
  for (const block of blocks) {
    if (!block.trim()) continue;
    let event = 'message';
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length > 0) {
      frames.push({ event, data: JSON.parse(dataLines.join('\n')) });
    }
  }
  return frames;
}

// =============================================================================
// Test 1: Pure Auto Model Resolution (Zero Role Config)
// =============================================================================

test('resolveAutoModelTarget resolves healthy candidate across balanced -> deep -> fast and handles empty gateway', () => {
  // Empty / disabled gateway returns clear Chinese message
  const emptyRes = resolveAutoModelTarget({
    resolveTarget: () => ({ slot: 'balanced', candidates: [] }),
    listProviders: () => [],
  });
  assert.equal(emptyRes.ok, false);
  assert.match(emptyRes.error, /模型网关/);

  // Slot probe order: balanced (empty) -> deep (error provider skipped if healthy exists) -> picks healthy candidate
  const triedSlots = [];
  const gw = {
    resolveTarget(arg = {}) {
      triedSlots.push(arg.slot ?? '(empty)');
      if (arg.slot === 'balanced') {
        return { slot: 'balanced', candidates: [] };
      }
      if (arg.slot === 'deep') {
        return {
          slot: 'deep',
          candidates: [
            {
              provider: { id: 'prov_bad', name: 'Bad', enabled: true, lastTestStatus: 'error' },
              modelId: 'bad-model',
            },
            {
              provider: { id: 'prov_ok', name: 'OpenAI', enabled: true, lastTestStatus: 'ok' },
              modelId: 'gpt-4.1-mini',
            },
          ],
        };
      }
      return { slot: arg.slot || 'fast', candidates: [] };
    },
  };

  const resolved = resolveAutoModelTarget(gw);
  assert.equal(resolved.ok, true);
  assert.ok(triedSlots.includes('balanced') && triedSlots.includes('deep'));
  assert.equal(resolved.providerId, 'prov_ok');
  assert.equal(resolved.modelId, 'gpt-4.1-mini');
});

// =============================================================================
// Test 2: Auto Multi-turn Tool Calling + Model GenUI `media_cards` Extraction
// =============================================================================

test('runMediaChatTurn runs auto model + discover_search + inventory_check and parses genui media_cards', async () => {
  const pluginCtx = createTestPluginCtx();
  const fetchImpl = createMockMediaFetch();
  const usageLogs = [];
  let llmRound = 0;

  const mockGateway = {
    resolveTarget() {
      return {
        slot: 'balanced',
        candidates: [
          {
            provider: { id: 'prov_main', name: 'MainGW', enabled: true, lastTestStatus: 'ok' },
            modelId: 'gpt-4.1',
          },
        ],
      };
    },
    async chatCompletion(req) {
      llmRound += 1;
      if (llmRound === 1) {
        // First turn: model invokes discover_search & inventory_check concurrently
        assert.ok(Array.isArray(req.tools) && req.tools.length === 8);
        return {
          content: '',
          toolCalls: [
            {
              id: 'call_discover_1',
              type: 'function',
              function: {
                name: 'media__discover_search',
                arguments: JSON.stringify({ query: '沙丘2', mediaType: 'movie' }),
              },
            },
            {
              id: 'call_inv_1',
              type: 'function',
              function: {
                name: 'media__inventory_check',
                arguments: JSON.stringify({ query: '沙丘2', tmdbId: '693134' }),
              },
            },
          ],
          usage: { promptTokens: 400, completionTokens: 60, totalTokens: 460 },
          model: 'gpt-4.1',
          providerId: 'prov_main',
        };
      }

      // Extract the real signed posterUrl from the discover_search tool message
      const discoverToolMsg = req.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_discover_1');
      const discoverPayload = JSON.parse(discoverToolMsg.content);
      const posterUrl = discoverPayload.items[0].posterUrl;
      assert.ok(posterUrl.startsWith('/api/media-hub/poster?'), `Expected signed same-origin poster, got: ${posterUrl}`);

      const genuiBlock = {
        type: 'media_cards',
        title: '为您找到《沙丘2》',
        layout: 'grid',
        items: [
          {
            id: 'tmdb-693134',
            tmdbId: 693134,
            mediaType: 'movie',
            title: '沙丘2',
            year: 2024,
            posterUrl,
            ratings: [
              { source: '豆瓣', score: '8.2', tone: 'ok' },
              { source: 'TMDB', score: '8.3', tone: 'blue' },
            ],
            specs: ['4K UHD', 'HDR'],
            inventory: [{ source: 'Emby', label: '4K HDR 已入库', state: 'owned_best' }],
            verdict: '家里 Emby 已有 4K HDR 版本，可直接观看或洗版 DoVi 原盘。',
            actions: [
              { label: '搜 MP 4K 种子', kind: 'prompt', prompt: '搜沙丘2 4K DoVi 种子', tone: 'blue' },
              { label: '口碑与版本排雷', kind: 'prompt', prompt: '沙丘2 哪个 4K 版本画质最好', tone: 'neutral' },
            ],
          },
        ],
      };

      return {
        content: `杰，家里 Emby 已经收录了《沙丘2》4K HDR 版本！\n\n\`\`\`genui\n${JSON.stringify(genuiBlock)}\n\`\`\``,
        toolCalls: [],
        usage: { promptTokens: 800, completionTokens: 180, totalTokens: 980 },
        model: 'gpt-4.1',
        providerId: 'prov_main',
      };
    },
    recordGatewayUsage(entry) {
      usageLogs.push(entry);
    },
  };

  const events = [];
  const res = await runMediaChatTurn({
    message: '帮我查查沙丘2家里有没有',
    pluginCtx,
    modelGateway: mockGateway,
    deps: { fetchImpl },
    stream: false,
    onEvent: (name, payload) => events.push({ name, payload }),
  });

  assert.equal(res.ok, true);
  assert.equal(llmRound, 2);
  assert.equal(usageLogs.length, 2);
  assert.equal(usageLogs[0].source, 'media-hub');
  assert.equal(usageLogs[0].roleId, 'media-hub');

  // Verify extracted & sanitized media_cards block
  const msg = res.assistantMessage;
  assert.ok(!msg.content.includes('```genui'), 'Cleaned prose should strip genui code fence');
  assert.equal(msg.blocks.length, 1);
  assert.equal(msg.blocks[0].type, 'media_cards');
  assert.equal(msg.blocks[0].items[0].title, '沙丘2');
  assert.ok(msg.blocks[0].items[0].posterUrl.startsWith('/api/media-hub/poster?'));
  assert.equal(msg.blocks[0].items[0].actions.length, 2);
  assert.equal(msg.blocks[0].items[0].inventory[0].state, 'owned_best');

  // Verify friendly Chinese tool progress events
  const toolStarts = events.filter((e) => e.name === 'tool_start');
  assert.equal(toolStarts.length, 2);
  assert.ok(toolStarts.some((e) => e.payload.label.includes('TMDB')));
  assert.ok(toolStarts.some((e) => e.payload.label.includes('Emby')));
  assert.ok(events.some((e) => e.name === 'final'));
});

// =============================================================================
// Test 3: Fallback Poster Card Auto-Synthesis When Model Outputs Plain Text Only
// =============================================================================

test('Fallback synthesis guarantees media_cards with signed poster & clickable buttons when model omits genui', async () => {
  const pluginCtx = createTestPluginCtx();
  const fetchImpl = createMockMediaFetch();
  let round = 0;

  const lightModelGateway = {
    resolveTarget: () => ({
      slot: 'fast',
      candidates: [{ provider: { id: 'prov_fast', name: 'Fast', enabled: true }, modelId: 'mini-fast' }],
    }),
    async chatCompletion() {
      round += 1;
      if (round === 1) {
        return {
          content: '',
          toolCalls: [
            {
              id: 'call_d',
              type: 'function',
              function: {
                name: 'media__discover_search',
                arguments: JSON.stringify({ query: '沙丘2', mediaType: 'movie' }),
              },
            },
            {
              id: 'call_i',
              type: 'function',
              function: {
                name: 'media__inventory_check',
                arguments: JSON.stringify({ query: '沙丘2', tmdbId: '693134' }),
              },
            },
          ],
          model: 'mini-fast',
          providerId: 'prov_fast',
        };
      }
      // Lightweight model forgets to emit any ```genui block and replies with plain text!
      return {
        content: '杰，已查到《沙丘2》（2024），TMDB 8.3 分，家里 Emby 媒体库已经有 4K 版本啦。',
        toolCalls: [],
        model: 'mini-fast',
        providerId: 'prov_fast',
      };
    },
    recordGatewayUsage() {},
  };

  const turn = await runMediaChatTurn({
    message: '搜一下沙丘2顺便看家里有没有',
    pluginCtx,
    modelGateway: lightModelGateway,
    deps: { fetchImpl },
    stream: false,
  });

  const blocks = turn.assistantMessage.blocks;
  assert.ok(Array.isArray(blocks) && blocks.length >= 1, 'Expected auto-synthesized media_cards block');
  const mediaBlock = blocks.find((b) => b.type === 'media_cards');
  assert.ok(mediaBlock, 'Fallback media_cards must be present');
  assert.equal(mediaBlock.items.length, 1);

  const card = mediaBlock.items[0];
  assert.equal(card.title, '沙丘2');
  assert.equal(card.tmdbId, 693134);
  assert.ok(card.posterUrl.startsWith('/api/media-hub/poster?'), 'Must preserve real signed same-origin posterUrl');
  assert.ok(card.ratings.some((r) => r.source === 'TMDB' && r.score === '8.3'));
  assert.ok(card.inventory.some((inv) => inv.source === 'Emby' && inv.state === 'owned_best'));
  assert.ok(card.actions.length >= 2, 'Must synthesize clickable prompt buttons');
  assert.ok(card.actions.every((a) => a.kind === 'prompt' && a.prompt.includes('沙丘2')));
});

test('Fallback synthesis also generates clickable torrent choices card after mp_torrents_search when model omits genui', async () => {
  const pluginCtx = createTestPluginCtx();
  const fetchImpl = createMockMediaFetch();
  let round = 0;

  const lightGw = {
    resolveTarget: () => ({
      slot: 'default',
      candidates: [{ provider: { id: 'p_light', name: 'Light', enabled: true }, modelId: 'light-1' }],
    }),
    async chatCompletion() {
      round += 1;
      if (round === 1) {
        return {
          content: '',
          toolCalls: [
            {
              id: 'call_mp_s',
              type: 'function',
              function: {
                name: 'media__mp_torrents_search',
                arguments: JSON.stringify({ query: '沙丘2', mediaType: 'movie' }),
              },
            },
          ],
          model: 'light-1',
          providerId: 'p_light',
        };
      }
      return {
        content: '杰，MoviePilot 搜到了 2 个《沙丘2》种子，推荐 MTeam 的 4K DoVi 2XFREE 版本。',
        toolCalls: [],
        model: 'light-1',
        providerId: 'p_light',
      };
    },
    recordGatewayUsage() {},
  };

  const turn = await runMediaChatTurn({
    message: '用 MoviePilot 搜一下沙丘2的种子',
    pluginCtx,
    modelGateway: lightGw,
    deps: { fetchImpl },
    stream: false,
  });

  const choicesBlock = turn.assistantMessage.blocks.find((b) => b.type === 'choices');
  assert.ok(choicesBlock, 'Expected auto-synthesized torrent choices block');
  const opts = choicesBlock.questions[0].options;
  assert.equal(opts.length, 2);
  assert.equal(opts[0].recommended, true);
  assert.ok(opts[0].label.includes('MTeam'));
  assert.match(opts[0].label, /2xfree/i);
  assert.ok(opts[0].prompt.includes('cacheSessionId=mps_'));
  assert.ok(opts[0].prompt.includes('resultRef=mp_res_1'));
});

// =============================================================================
// Test 4: Write Operation Interception (`pendingConfirm`) + Confirm Approve/Reject
// =============================================================================

test('download_dispatch is intercepted into pendingConfirm and executes only after explicit approve', async () => {
  const pluginCtx = createTestPluginCtx();
  let mpDownloadDispatchedCount = 0;
  let lastDispatchedBody = null;
  const fetchImpl = createMockMediaFetch({
    onMpDownload(body) {
      mpDownloadDispatchedCount += 1;
      lastDispatchedBody = body;
    },
  });

  let round = 0;
  let capturedCacheSessionId = '';

  const gw = {
    resolveTarget: () => ({
      slot: 'chat',
      candidates: [{ provider: { id: 'p1', name: 'P1', enabled: true }, modelId: 'm1' }],
    }),
    async chatCompletion(req) {
      round += 1;
      if (round === 1) {
        return {
          content: '',
          toolCalls: [
            {
              id: 'call_mp_search',
              type: 'function',
              function: {
                name: 'media__mp_torrents_search',
                arguments: JSON.stringify({ query: '沙丘2', mediaType: 'movie' }),
              },
            },
          ],
          model: 'm1',
          providerId: 'p1',
        };
      }
      if (round === 2) {
        const searchToolMsg = req.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_mp_search');
        const parsed = JSON.parse(searchToolMsg.content);
        assert.equal(parsed.ok, true);
        assert.ok(parsed.cacheSessionId);
        assert.ok(!searchToolMsg.content.includes('SUPER_SECRET_PASSKEY_999'), 'PT Passkey must NEVER leak');
        capturedCacheSessionId = parsed.cacheSessionId;

        return {
          content: '',
          toolCalls: [
            {
              id: 'call_dispatch',
              type: 'function',
              function: {
                name: 'media__download_dispatch',
                arguments: JSON.stringify({
                  mode: 'mp_result',
                  cacheSessionId: capturedCacheSessionId,
                  resultRef: 'mp_res_1',
                  title: '沙丘2 4K Remux DoVi',
                  tmdbId: '693134',
                }),
              },
            },
          ],
          model: 'm1',
          providerId: 'p1',
        };
      }
      return {
        content: '杰，已为你锁定 MTeam 的 4K DoVi 2XFREE 原盘种子，点击下方「确认执行」即可安全下发 MoviePilot 下载。',
        toolCalls: [],
        model: 'm1',
        providerId: 'p1',
      };
    },
    recordGatewayUsage() {},
  };

  // Turn 1: write tool must be intercepted, NOT executed!
  const turn = await runMediaChatTurn({
    message: '帮我找沙丘2最优选的 4K FREE 种子直接下发下载',
    pluginCtx,
    modelGateway: gw,
    deps: { fetchImpl },
    stream: false,
  });

  assert.equal(mpDownloadDispatchedCount, 0, 'Write tool MUST NOT execute before user confirmation');
  const pc = turn.assistantMessage.pendingConfirm;
  assert.ok(pc, 'Assistant message must carry persisted pendingConfirm');
  assert.equal(pc.toolName, 'media__download_dispatch');
  assert.equal(pc.riskLevel, 'high');
  assert.equal(pc.args.cacheSessionId, capturedCacheSessionId);
  assert.equal(pc.args.resultRef, 'mp_res_1');
  assert.ok(pc.summary.includes('MTeam'), 'Confirm summary should enrich with cached torrent metadata');
  assert.ok(!pc.summary.includes('SUPER_SECRET_PASSKEY_999'), 'Confirm summary must never leak PT Passkey');

  // Approve confirmation -> actually executes MoviePilot download & appends receipt message!
  const confirmRes = await executeConfirmedMediaAction({
    sessionId: turn.session.id,
    messageId: turn.assistantMessage.id,
    decision: 'approve',
    pluginCtx,
    deps: { fetchImpl },
  });

  assert.equal(confirmRes.ok, true);
  assert.equal(mpDownloadDispatchedCount, 1, 'Approved action must execute downstream MoviePilot download');
  assert.ok(lastDispatchedBody, 'MoviePilot download payload should be sent');
  assert.equal(confirmRes.result.dispatched, true);
  assert.equal(confirmRes.result.resultRef, 'mp_res_1');
  assert.ok(confirmRes.receiptMessage.content.includes('已为你执行下载下发'));

  // Confirm state cleared on original message, re-confirming must fail with 409
  const allMsgs = listChatMessages(pluginCtx.pluginDb, turn.session.id);
  const origMsg = allMsgs.find((m) => m.id === turn.assistantMessage.id);
  assert.equal(origMsg.pendingConfirm, null);
  assert.equal(allMsgs.length, 3, 'user + assistant(confirm) + assistant(receipt)');

  await assert.rejects(
    () =>
      executeConfirmedMediaAction({
        sessionId: turn.session.id,
        messageId: turn.assistantMessage.id,
        decision: 'approve',
        pluginCtx,
        deps: { fetchImpl },
      }),
    (err) => err.statusCode === 409
  );
});

// =============================================================================
// Test 5: HTTP Routes Closure (Sessions CRUD, Sync Send, SSE Stream, Confirm Reject)
// =============================================================================

test('HTTP chat routes support session lifecycle, SSE streaming, sync JSON, and confirm reject', async () => {
  const pluginCtx = createTestPluginCtx();
  const fetchImpl = createMockMediaFetch();

  let sendCount = 0;
  const mockGateway = {
    resolveTarget: () => ({
      slot: 'chat',
      candidates: [{ provider: { id: 'p_sse', name: 'SSE', enabled: true }, modelId: 'auto-model' }],
    }),
    async chatCompletion() {
      sendCount += 1;
      if (sendCount === 1) {
        return {
          content: '杰，收到！这里是影音中枢专属聊天室。',
          toolCalls: [],
          usage: { promptTokens: 50, completionTokens: 20, totalTokens: 70 },
          model: 'auto-model',
          providerId: 'p_sse',
        };
      }
      if (sendCount === 2) {
        // Trigger a write tool to test confirm reject via HTTP route
        return {
          content: '',
          toolCalls: [
            {
              id: 'call_sub_add',
              type: 'function',
              function: {
                name: 'media__mp_subscribe_manage',
                arguments: JSON.stringify({
                  action: 'add',
                  title: '三体',
                  mediaType: 'tv',
                  year: 2024,
                  season: 1,
                }),
              },
            },
          ],
          model: 'auto-model',
          providerId: 'p_sse',
        };
      }
      return {
        content: '杰，已准备好为《三体》第 1 季添加 MoviePilot 订阅，请确认。',
        toolCalls: [],
        model: 'auto-model',
        providerId: 'p_sse',
      };
    },
    recordGatewayUsage() {},
  };

  const callRoute = async ({ method, pathname, body = null, headers = {} }) => {
    const io = createMockReqRes({ method, url: pathname, body, headers });
    const handled = await handleMediaHubRoutes(
      {
        req: io.req,
        res: io.res,
        pathname,
        url: new URL(`http://localhost${pathname}`),
        user: { id: 'u1', username: 'jie', role: 'admin' },
        modelGateway: mockGateway,
      },
      pluginCtx,
      { fetchImpl }
    );
    assert.equal(handled, true);
    await io.done;
    return io;
  };

  // 1. GET /api/media-hub/chat/sessions auto-creates 1 default session
  const list1 = await callRoute({ method: 'GET', pathname: '/api/media-hub/chat/sessions' });
  assert.equal(list1.getStatus(), 200);
  const list1Json = list1.getJson();
  assert.equal(list1Json.ok, true);
  assert.equal(list1Json.sessions.length, 1);

  // 2. POST /api/media-hub/chat/sessions creates a dedicated session
  const created = await callRoute({
    method: 'POST',
    pathname: '/api/media-hub/chat/sessions',
    body: { title: '周末片单' },
  });
  assert.equal(created.getStatus(), 201);
  const sessionId = created.getJson().session.id;
  assert.ok(sessionId);

  // 3. POST /api/media-hub/chat/send with SSE streaming
  const sseResp = await callRoute({
    method: 'POST',
    pathname: '/api/media-hub/chat/send',
    headers: { accept: 'text/event-stream' },
    body: { sessionId, message: '你好影音参谋', stream: true },
  });
  assert.equal(sseResp.getStatus(), 200);
  assert.ok(String(sseResp.getHeaders()['Content-Type'] || '').includes('text/event-stream'));
  const frames = parseSseFrames(sseResp.getRawText());
  assert.ok(frames.some((f) => f.event === 'status'));
  assert.ok(frames.some((f) => f.event === 'delta'));
  const finalFrame = frames.find((f) => f.event === 'final');
  assert.ok(finalFrame, 'SSE must emit final event');
  assert.equal(finalFrame.data.session.id, sessionId);
  assert.ok(finalFrame.data.message.content.includes('影音中枢'));

  // 4. POST /api/media-hub/chat/send with stream: false -> sync JSON with pendingConfirm
  const syncResp = await callRoute({
    method: 'POST',
    pathname: '/api/media-hub/chat/send',
    body: { sessionId, message: '帮我订阅三体第一季', stream: false },
  });
  assert.equal(syncResp.getStatus(), 200);
  const syncJson = syncResp.getJson();
  assert.equal(syncJson.ok, true);
  assert.equal(syncJson.assistantMessage.pendingConfirm.toolName, 'media__mp_subscribe_manage');

  // 5. POST /api/media-hub/chat/confirm with decision: reject
  const rejectResp = await callRoute({
    method: 'POST',
    pathname: '/api/media-hub/chat/confirm',
    body: {
      sessionId,
      messageId: syncJson.assistantMessage.id,
      decision: 'reject',
    },
  });
  assert.equal(rejectResp.getStatus(), 200);
  const rejectJson = rejectResp.getJson();
  assert.equal(rejectJson.ok, true);
  assert.equal(rejectJson.cancelled, true);
  assert.ok(rejectJson.receiptMessage.content.includes('已取消'));

  // 6. GET /api/media-hub/chat/sessions/:id/messages verifies full persistence
  const msgsResp = await callRoute({
    method: 'GET',
    pathname: `/api/media-hub/chat/sessions/${encodeURIComponent(sessionId)}/messages`,
  });
  assert.equal(msgsResp.getStatus(), 200);
  const msgsJson = msgsResp.getJson();
  assert.equal(msgsJson.ok, true);
  assert.equal(msgsJson.messages.length, 5); // 2 user + 2 assistant + 1 reject receipt

  // 7. DELETE /api/media-hub/chat/sessions/:id deletes session and messages
  const delResp = await callRoute({
    method: 'DELETE',
    pathname: `/api/media-hub/chat/sessions/${encodeURIComponent(sessionId)}`,
  });
  assert.equal(delResp.getStatus(), 200);
  assert.equal(delResp.getJson().ok, true);
  assert.equal(getChatSession(pluginCtx.pluginDb, sessionId), null);
  assert.equal(listChatMessages(pluginCtx.pluginDb, sessionId).length, 0);
  assert.equal(listChatSessions(pluginCtx.pluginDb).length, 1);
});
