import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { createApp } from '../server/index.mjs';
import {
  CODEX_QUOTA_BACKOFF_MS,
  CODEX_QUOTA_COOLDOWN_MS,
  CODEX_QUOTA_MIN_TTL_MS,
  codexOAuthChatCompletion,
  codexOAuthStreamCompletion,
  consumeCodexOAuthPkceSession,
  createCodexOAuthPkceSession,
  decodeJwtPayloadSafe,
  ensureFreshCodexBundle,
  extractAuthCodeAndState,
  fetchCodexWhamQuota,
  parseCodexAuthBundle,
  requestJsonViaProxy,
  requestStreamViaProxy,
  resetCodexQuotaGuardState,
  summarizeCodexAuthMeta,
} from '../server/lib/model-gateway/codex-oauth.mjs';
import {
  fetchProviderQuota,
  invalidateQuotaCache,
  resetOfficialQuotaGuardState,
} from '../server/lib/model-gateway/quota.mjs';

function makeTmpDir(prefix = 'kuro-codex-oauth-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeJwt(payloadObj) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = Buffer.from('fake-signature').toString('base64url');
  return `${header}.${payload}.${sig}`;
}

function startServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        url: `${server instanceof https.Server ? 'https' : 'http'}://127.0.0.1:${addr.port}`,
      });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function reqJson(baseUrl, pathname, { method = 'GET', token = '', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text };
}

test('Codex OAuth: JWT claim decoder & dual-format auth bundle parser (no raw token leakage)', () => {
  const futureExpSec = Math.floor(Date.now() / 1000) + 3600;
  const fakeAccessJwt = makeFakeJwt({
    exp: futureExpSec,
    iat: futureExpSec - 3600,
    email: 'jie.tester@example.com',
    'https://api.openai.com/auth': {
      chatgpt_account_id: 'acct_abcdef1234567890',
      chatgpt_plan_type: 'plus',
    },
  });

  const decoded = decodeJwtPayloadSafe(fakeAccessJwt);
  assert.equal(decoded.exp, futureExpSec);
  assert.equal(decoded.chatgpt_account_id, 'acct_abcdef1234567890');
  assert.equal(decoded.chatgpt_plan_type, 'plus');
  assert.equal(decoded.email, 'jie.tester@example.com');
  assert.equal(decodeJwtPayloadSafe('not-a-jwt'), null);

  // Format 1: Codex CLI ~/.codex/auth.json nested format
  const cliBundle = parseCodexAuthBundle(
    JSON.stringify({
      tokens: {
        access_token: fakeAccessJwt,
        refresh_token: 'rt_secret_cli_999',
        id_token: fakeAccessJwt,
      },
      last_refresh: '2026-12-14T00:00:00Z',
    })
  );
  assert.equal(cliBundle.access_token, fakeAccessJwt);
  assert.equal(cliBundle.refresh_token, 'rt_secret_cli_999');
  assert.equal(cliBundle.account_id, 'acct_abcdef1234567890');
  assert.equal(cliBundle.plan_type, 'plus');
  assert.equal(cliBundle.email, 'jie.tester@example.com');
  assert.equal(cliBundle.expires_at, futureExpSec * 1000);
  assert.equal(cliBundle.updated_at, '2026-12-14T00:00:00Z');

  // Format 2: Flat ChatGPT/LiteLLM format
  const flatBundle = parseCodexAuthBundle({
    access_token: fakeAccessJwt,
    refresh_token: 'rt_flat_888',
    account_id: 'acct_override_9999',
    expires_at: futureExpSec * 1000,
  });
  assert.equal(flatBundle.account_id, 'acct_override_9999');
  assert.equal(flatBundle.plan_type, 'plus');
  assert.equal(flatBundle.refresh_token, 'rt_flat_888');

  // Masked summary must NEVER leak raw tokens or full account_id
  const meta = summarizeCodexAuthMeta(cliBundle);
  const serialized = JSON.stringify(meta);
  assert.equal(meta.configured, true);
  assert.equal(meta.planType, 'plus');
  assert.equal(meta.hasRefreshToken, true);
  assert.equal(meta.isExpired, false);
  assert.ok(meta.accountIdMasked.includes('••••'));
  assert.ok(!serialized.includes('rt_secret_cli_999'));
  assert.ok(!serialized.includes(fakeAccessJwt));
  assert.ok(!serialized.includes('acct_abcdef1234567890'));
});

test('Codex OAuth: PKCE session store, S256 verification & callback URL/code extraction', () => {
  const session = createCodexOAuthPkceSession();
  assert.ok(session.sessionId.startsWith('pkce_'));
  assert.ok(session.state.length >= 20);
  const authUrl = new URL(session.authorizeUrl);
  assert.equal(authUrl.searchParams.get('response_type'), 'code');
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authUrl.searchParams.get('state'), session.state);

  // Extract from full callback URL
  const fromUrl = extractAuthCodeAndState(
    `http://localhost:1455/auth/callback?code=ac_test_123&state=${encodeURIComponent(session.state)}`
  );
  assert.equal(fromUrl.code, 'ac_test_123');
  assert.equal(fromUrl.state, session.state);

  // Extract from raw code
  const fromRaw = extractAuthCodeAndState('ac_raw_456');
  assert.equal(fromRaw.code, 'ac_raw_456');
  assert.equal(fromRaw.state, '');

  // Mismatched state rejects without crashing
  assert.throws(
    () => consumeCodexOAuthPkceSession(session.sessionId, 'wrong_state'),
    /state/i
  );

  // Valid consume succeeds once and matches S256 challenge
  const consumed = consumeCodexOAuthPkceSession(session.sessionId, session.state);
  const recomputed = crypto.createHash('sha256').update(consumed.codeVerifier).digest('base64url');
  assert.equal(recomputed, authUrl.searchParams.get('code_challenge'));

  // Second consume fails (single-use)
  assert.throws(() => consumeCodexOAuthPkceSession(session.sessionId, session.state), /过期|不存在/);
});

test('Codex OAuth: Single-flight auto-refresh, 401 once-retry, SSE streaming & tool_call parsing', async () => {
  let tokenRefreshHits = 0;
  let responsesHits = 0;
  let lastRequestHeaders = null;
  let lastRequestBody = null;

  const freshExpSec = Math.floor(Date.now() / 1000) + 7200;
  const expiredExpSec = Math.floor(Date.now() / 1000) + 60; // within 5m margin
  const initialJwt = makeFakeJwt({
    exp: expiredExpSec,
    'https://api.openai.com/auth': { chatgpt_account_id: 'acct_single_flight_1', chatgpt_plan_type: 'pro' },
  });
  const refreshedJwt1 = makeFakeJwt({
    exp: freshExpSec,
    'https://api.openai.com/auth': { chatgpt_account_id: 'acct_single_flight_1', chatgpt_plan_type: 'pro' },
  });
  const refreshedJwt2 = makeFakeJwt({
    exp: freshExpSec + 3600,
    'https://api.openai.com/auth': { chatgpt_account_id: 'acct_single_flight_1', chatgpt_plan_type: 'pro' },
  });

  const mockServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString('utf8');

    if (req.url === '/oauth/token') {
      tokenRefreshHits += 1;
      await new Promise((r) => setTimeout(r, 40)); // delay to verify concurrent single-flight
      const params = new URLSearchParams(bodyText);
      assert.equal(params.get('grant_type'), 'refresh_token');
      const nextToken = tokenRefreshHits === 1 ? refreshedJwt1 : refreshedJwt2;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          access_token: nextToken,
          refresh_token: `rt_rotated_${tokenRefreshHits}`,
          expires_in: 7200,
        })
      );
      return;
    }

    if (req.url === '/backend-api/codex/responses') {
      responsesHits += 1;
      lastRequestHeaders = req.headers;
      lastRequestBody = JSON.parse(bodyText);

      // Force HTTP 401 on the very first inference attempt to test auto-refresh & once-retry
      if (responsesHits === 1) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: 'token_expired' }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        `event: response.reasoning_summary_text.delta\ndata: ${JSON.stringify({ type: 'response.reasoning_summary_text.delta', delta: 'Thinking...' })}\n\n`
      );
      res.write(
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'Hello ' })}\n\n`
      );
      res.write(
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'Codex!' })}\n\n`
      );
      res.write(
        `event: response.output_item.done\ndata: ${JSON.stringify({
          type: 'response.output_item.done',
          output_index: 1,
          item: {
            type: 'function_call',
            call_id: 'call_weather_1',
            name: 'get_weather',
            arguments: '{"city":"Shanghai"}',
          },
        })}\n\n`
      );
      res.write(
        `event: response.completed\ndata: ${JSON.stringify({
          type: 'response.completed',
          response: {
            model: 'gpt-5.4',
            status: 'completed',
            usage: { input_tokens: 42, output_tokens: 18, total_tokens: 60 },
          },
        })}\n\n`
      );
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  const srv = await startServer(mockServer);
  try {
    const persisted = [];
    const rawSecret = JSON.stringify({
      access_token: initialJwt,
      refresh_token: 'rt_initial_1',
    });

    // 5 concurrent ensureFreshCodexBundle calls -> ONLY 1 HTTP refresh call!
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        ensureFreshCodexBundle({
          providerId: 'prov_sf_test',
          rawSecret,
          tokenUrl: `${srv.url}/oauth/token`,
          onRefreshed: (json) => persisted.push(json),
        })
      )
    );
    assert.equal(tokenRefreshHits, 1, 'concurrent refresh calls must coalesce via single-flight');
    assert.equal(persisted.length, 1);
    for (const r of results) {
      assert.equal(r.bundle.access_token, refreshedJwt1);
      assert.equal(r.bundle.refresh_token, 'rt_rotated_1');
    }

    // Stream completion: 1st call hits 401 -> auto-refreshes -> retries once -> streams content + reasoning + tool_call + usage
    const streamedChunks = [];
    const out = await codexOAuthStreamCompletion(
      {
        id: 'prov_sf_test',
        baseUrl: `${srv.url}/backend-api/codex/responses`,
      },
      persisted[0],
      {
        model: 'gpt-5.4',
        messages: [
          { role: 'system', content: 'Be precise.' },
          { role: 'user', content: 'Check weather in Shanghai' },
        ],
        reasoningEffort: 'medium',
        tools: [
          {
            type: 'function',
            function: {
              name: 'get_weather',
              description: 'Get weather',
              parameters: { type: 'object', properties: { city: { type: 'string' } } },
            },
          },
        ],
        tokenUrl: `${srv.url}/oauth/token`,
        onRefreshed: (json) => persisted.push(json),
      },
      (chunk) => streamedChunks.push(chunk)
    );

    assert.equal(responsesHits, 2, 'must retry exactly once after HTTP 401');
    assert.equal(tokenRefreshHits, 2, 'must refresh token on HTTP 401');
    assert.equal(persisted.length, 2, 'must persist refreshed bundle back to Vault');
    assert.equal(lastRequestHeaders.authorization, `Bearer ${refreshedJwt2}`);
    assert.equal(lastRequestHeaders['chatgpt-account-id'], 'acct_single_flight_1');
    assert.equal(lastRequestHeaders['openai-beta'], 'responses=experimental');
    assert.equal(lastRequestHeaders.originator, 'codex_cli_rs');
    assert.equal(lastRequestBody.store, false);
    assert.equal(lastRequestBody.stream, true);
    assert.equal(lastRequestBody.instructions, 'Be precise.');
    assert.deepEqual(lastRequestBody.reasoning, { effort: 'medium', summary: 'auto' });

    assert.equal(out.content, 'Hello Codex!');
    assert.equal(out.reasoning, 'Thinking...');
    assert.equal(out.toolCalls.length, 1);
    assert.equal(out.toolCalls[0].function.name, 'get_weather');
    assert.equal(out.usage.totalTokens, 60);
    assert.ok(streamedChunks.some((c) => c.type === 'content' && c.delta === 'Hello '));
    assert.ok(streamedChunks.some((c) => c.type === 'reasoning' && c.delta === 'Thinking...'));
    assert.ok(streamedChunks.some((c) => c.type === 'tool_call'));
    assert.ok(streamedChunks.some((c) => c.type === 'usage'));

    // Non-streaming helper also works cleanly
    const nonStream = await codexOAuthChatCompletion(
      { id: 'prov_sf_test', baseUrl: `${srv.url}/backend-api/codex/responses` },
      persisted[1],
      { model: 'gpt-5.4', messages: [{ role: 'user', content: 'hi' }], tokenUrl: `${srv.url}/oauth/token` }
    );
    assert.equal(nonStream.content, 'Hello Codex!');
  } finally {
    await closeServer(mockServer);
  }
});

test('Codex OAuth: HTTP forward proxy & HTTPS CONNECT tunneling (zero external deps)', async () => {
  let proxyForwardHits = 0;
  let proxyConnectHits = 0;
  let sawProxyAuth = '';

  const httpTarget = http.createServer((req, res) => {
    if (req.url === '/stream-test') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ ok: true, via: 'http-proxy' })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });

  // Generate ephemeral self-signed cert via Node crypto/openssl only if available; test CONNECT tunnel regardless
  let httpsTarget = null;
  let httpsTargetInfo = null;
  const tmpCertDir = makeTmpDir('kuro-tls-');
  try {
    const keyPath = path.join(tmpCertDir, 'key.pem');
    const certPath = path.join(tmpCertDir, 'cert.pem');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-nodes',
        '-subj',
        '/CN=127.0.0.1',
      ],
      { stdio: 'ignore' }
    );
    httpsTarget = https.createServer(
      {
        key: fs.readFileSync(keyPath),
        cert: fs.readFileSync(certPath),
      },
      (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, tlsTunnel: true, path: req.url }));
      }
    );
    httpsTargetInfo = await startServer(httpsTarget);
  } catch {
    // openssl unavailable in PATH; skip HTTPS CONNECT half gracefully
  }

  const proxyServer = http.createServer((req, res) => {
    proxyForwardHits += 1;
    sawProxyAuth = String(req.headers['proxy-authorization'] || '');
    const target = new URL(req.url);
    const upReq = http.request(
      {
        hostname: target.hostname,
        port: target.port || 80,
        path: `${target.pathname}${target.search}`,
        method: req.method,
        headers: { ...req.headers, host: target.host },
      },
      (upRes) => {
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
      }
    );
    req.pipe(upReq);
  });

  proxyServer.on('connect', (req, clientSocket, head) => {
    proxyConnectHits += 1;
    sawProxyAuth = String(req.headers['proxy-authorization'] || '');
    const [host, portStr] = String(req.url || '').split(':');
    const serverSocket = net.connect(Number(portStr) || 443, host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length > 0) serverSocket.write(head);
      serverSocket.pipe(clientSocket);
      clientSocket.pipe(serverSocket);
    });
    serverSocket.on('error', () => clientSocket.destroy());
  });

  const httpInfo = await startServer(httpTarget);
  const proxyInfo = await startServer(proxyServer);
  const proxyUrlWithAuth = `http://alice:s3cr3t@127.0.0.1:${proxyInfo.port}`;

  try {
    // 1. HTTP JSON via forward proxy
    const res1 = await requestJsonViaProxy('GET', `${httpInfo.url}/hello`, {
      proxyUrl: proxyUrlWithAuth,
      timeoutMs: 5000,
    });
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.json.path, '/hello');
    assert.equal(proxyForwardHits, 1);
    assert.ok(sawProxyAuth.startsWith('Basic '));

    // 2. HTTP SSE stream via forward proxy
    const events = [];
    const res2 = await requestStreamViaProxy(`${httpInfo.url}/stream-test`, {
      body: { ping: 1 },
      proxyUrl: proxyUrlWithAuth,
      timeoutMs: 5000,
      onEvent: (evt) => events.push(evt),
    });
    assert.equal(res2.statusCode, 200);
    assert.equal(proxyForwardHits, 2);
    assert.ok(events.some((e) => e.data?.via === 'http-proxy'));

    // 3. HTTPS JSON via HTTP CONNECT tunnel + TLS upgrade
    if (httpsTargetInfo) {
      const res3 = await requestJsonViaProxy('GET', `${httpsTargetInfo.url}/secure-check`, {
        proxyUrl: proxyUrlWithAuth,
        tlsInsecure: true,
        timeoutMs: 5000,
      });
      assert.equal(res3.statusCode, 200);
      assert.equal(res3.json.tlsTunnel, true);
      assert.equal(proxyConnectHits, 1);
    }
  } finally {
    await closeServer(proxyServer);
    await closeServer(httpTarget);
    if (httpsTarget) await closeServer(httpsTarget);
    fs.rmSync(tmpCertDir, { recursive: true, force: true });
  }
});

test('Anti-Risk-Control Guardrails: 15m TTL cache, 60s manual cooldown & 60m 429/403 circuit-breaker backoff (Codex + DeepSeek)', async () => {
  resetOfficialQuotaGuardState();
  resetCodexQuotaGuardState();

  let whamHits = 0;
  let tokenHits = 0;
  let deepseekHits = 0;
  let whamMode = 'ok';
  let deepseekMode = 'ok';

  const mockServer = http.createServer((req, res) => {
    if (req.url === '/oauth/token') {
      tokenHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'unexpected-refresh', expires_in: 3600 }));
      return;
    }
    if (req.url === '/backend-api/wham/usage') {
      whamHits += 1;
      if (whamMode === '429') {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: 'Too Many Requests' }));
        return;
      }
      if (whamMode === '403') {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: 'WAF challenge' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          plan_type: 'plus',
          rate_limit: {
            allowed: true,
            limit_reached: false,
            primary_window: { used_percent: 32, limit_window_seconds: 18000, reset_after_seconds: 7200 },
            secondary_window: { used_percent: 18, limit_window_seconds: 604800, reset_after_seconds: 250000 },
          },
          credits: { has_credits: true, unlimited: false, balance: 12.5 },
        })
      );
      return;
    }
    if (req.url === '/deepseek/balance') {
      deepseekHits += 1;
      if (deepseekMode === '429') {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'rate limited' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          is_available: true,
          balance_infos: [{ currency: 'CNY', total_balance: '88.50', granted_balance: '0', topped_up_balance: '88.50' }],
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const srv = await startServer(mockServer);
  try {
    const t0 = 1_800_000_000_000;
    const validJwt = makeFakeJwt({
      exp: Math.floor((t0 + 4 * 3600_000) / 1000),
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct_guard_1', chatgpt_plan_type: 'plus' },
    });
    const secret = JSON.stringify({ access_token: validJwt, refresh_token: 'rt_guard_1' });
    const codexProvider = {
      id: 'prov_codex_guard',
      name: 'Codex Guard Test',
      protocol: 'openai-codex-oauth',
      baseUrl: `${srv.url}/backend-api/codex/responses`,
    };

    // 1. Initial Codex quota fetch -> hits upstream once, NEVER calls refresh_token speculatively
    const q1 = await fetchCodexWhamQuota(codexProvider, secret, {
      tokenUrl: `${srv.url}/oauth/token`,
      nowMs: t0,
      jitterMs: 0,
    });
    assert.equal(whamHits, 1);
    assert.equal(tokenHits, 0, 'must NOT call refresh_token speculatively');
    assert.equal(q1.status, 'healthy');
    assert.equal(q1.percentUsed, 32);
    assert.equal(q1.remaining, 68);
    assert.equal(q1.total, 100);
    assert.equal(q1.unit, '%');
    assert.equal(q1.details.planType, 'plus');
    assert.equal(q1.cached, false);

    // 2. Subsequent call 10 minutes later (within 15-min TTL) -> served from cache, 0 upstream hits
    const q2 = await fetchCodexWhamQuota(codexProvider, secret, {
      tokenUrl: `${srv.url}/oauth/token`,
      nowMs: t0 + 10 * 60_000,
      jitterMs: 0,
    });
    assert.equal(whamHits, 1, 'must stay cached within 15-minute minimum TTL');
    assert.equal(q2.cached, true);
    assert.equal(q2.percentUsed, 32);

    // 3. Manual forceRefresh 20 seconds after initial fetch -> blocked by 60s cooldown!
    const q3 = await fetchCodexWhamQuota(codexProvider, secret, {
      tokenUrl: `${srv.url}/oauth/token`,
      forceRefresh: true,
      nowMs: t0 + 20_000,
      jitterMs: 0,
    });
    assert.equal(whamHits, 1, '60-second manual refresh cooldown must prevent upstream hit');
    assert.equal(q3.cached, true);
    assert.equal(q3.cooldownActive, true);
    assert.ok(q3.cooldownRemainingSec >= 39);

    // 4. Manual forceRefresh 65 seconds later, upstream returns 429 -> triggers 60-min circuit breaker & returns stale cached card!
    whamMode = '429';
    const q4 = await fetchCodexWhamQuota(codexProvider, secret, {
      tokenUrl: `${srv.url}/oauth/token`,
      forceRefresh: true,
      nowMs: t0 + CODEX_QUOTA_COOLDOWN_MS + 5_000,
      jitterMs: 0,
    });
    assert.equal(whamHits, 2, 'must not retry after HTTP 429');
    assert.equal(q4.stale, true);
    assert.equal(q4.backoffActive, true);
    assert.equal(q4.percentUsed, 32, 'must return last cached stale numbers cleanly');
    assert.ok(q4.antiRiskNote.includes('60 分钟'));

    // 5. Even forceRefresh 30 minutes later during backoff -> ZERO upstream hits!
    const q5 = await fetchCodexWhamQuota(codexProvider, secret, {
      tokenUrl: `${srv.url}/oauth/token`,
      forceRefresh: true,
      nowMs: t0 + CODEX_QUOTA_COOLDOWN_MS + 5_000 + 30 * 60_000,
      jitterMs: 0,
    });
    assert.equal(whamHits, 2, 'active 60m backoff must suppress all upstream probes');
    assert.equal(q5.backoffActive, true);
    assert.equal(q5.stale, true);

    // 6. After 60-minute backoff expires -> recovers cleanly!
    whamMode = 'ok';
    const q6 = await fetchCodexWhamQuota(codexProvider, secret, {
      tokenUrl: `${srv.url}/oauth/token`,
      nowMs: t0 + CODEX_QUOTA_COOLDOWN_MS + 5_000 + CODEX_QUOTA_BACKOFF_MS + 1000,
      jitterMs: 0,
    });
    assert.equal(whamHits, 3);
    assert.equal(q6.backoffActive, false);
    assert.equal(q6.stale, false);
    assert.equal(q6.percentUsed, 32);

    // 7. DeepSeek balance adapter also enforces 15m TTL, 60s cooldown & 60m 429 backoff
    const dsProvider = {
      id: 'prov_deepseek_guard',
      name: 'DeepSeek',
      presetId: 'deepseek',
      protocol: 'openai-chat',
      baseUrl: 'https://api.deepseek.com/v1',
      quotaConfig: { mode: 'provider-balance-api', adapterId: 'deepseek-balance' },
    };
    const d1 = await fetchProviderQuota(dsProvider, 'sk-ds-test', null, {
      balanceUrl: `${srv.url}/deepseek/balance`,
      nowMs: t0,
      jitterMs: 0,
    });
    assert.equal(deepseekHits, 1);
    assert.equal(d1.remaining, 88.5);
    assert.equal(d1.status, 'healthy');

    // Within 15 min -> cached
    const d2 = await fetchProviderQuota(dsProvider, 'sk-ds-test', null, {
      balanceUrl: `${srv.url}/deepseek/balance`,
      nowMs: t0 + CODEX_QUOTA_MIN_TTL_MS - 10_000,
      jitterMs: 0,
    });
    assert.equal(deepseekHits, 1);
    assert.equal(d2.cached, true);

    // Within 60s forceRefresh -> cooldown
    const d3 = await fetchProviderQuota(dsProvider, 'sk-ds-test', null, {
      balanceUrl: `${srv.url}/deepseek/balance`,
      forceRefresh: true,
      nowMs: t0 + 15_000,
      jitterMs: 0,
    });
    assert.equal(deepseekHits, 1);
    assert.equal(d3.cooldownActive, true);

    // Past 60s forceRefresh + 429 -> 60m backoff returning stale 88.5 balance
    deepseekMode = '429';
    const d4 = await fetchProviderQuota(dsProvider, 'sk-ds-test', null, {
      balanceUrl: `${srv.url}/deepseek/balance`,
      forceRefresh: true,
      nowMs: t0 + 70_000,
      jitterMs: 0,
    });
    assert.equal(deepseekHits, 2);
    assert.equal(d4.backoffActive, true);
    assert.equal(d4.stale, true);
    assert.equal(d4.remaining, 88.5);

    // During backoff -> 0 hits
    const d5 = await fetchProviderQuota(dsProvider, 'sk-ds-test', null, {
      balanceUrl: `${srv.url}/deepseek/balance`,
      forceRefresh: true,
      nowMs: t0 + 70_000 + 20 * 60_000,
      jitterMs: 0,
    });
    assert.equal(deepseekHits, 2);
    assert.equal(d5.backoffActive, true);
  } finally {
    resetOfficialQuotaGuardState();
    await closeServer(mockServer);
  }
});

test('Codex OAuth E2E: REST API routes, Vault encryption, proxyUrl persistence, test/sync & live streaming', async () => {
  resetOfficialQuotaGuardState();
  invalidateQuotaCache();

  const futureExpSec = Math.floor(Date.now() / 1000) + 7200;
  const exchangedJwt = makeFakeJwt({
    exp: futureExpSec,
    email: 'owner@homenet.local',
    'https://api.openai.com/auth': { chatgpt_account_id: 'acct_e2e_99887766', chatgpt_plan_type: 'pro' },
  });
  const rotatedJwt = makeFakeJwt({
    exp: futureExpSec + 7200,
    email: 'owner@homenet.local',
    'https://api.openai.com/auth': { chatgpt_account_id: 'acct_e2e_99887766', chatgpt_plan_type: 'pro' },
  });

  const mockCodex = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString('utf8');

    if (req.url === '/oauth/token') {
      const form = new URLSearchParams(bodyText);
      const grantType = form.get('grant_type');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (grantType === 'authorization_code') {
        res.end(
          JSON.stringify({
            access_token: exchangedJwt,
            refresh_token: 'rt_e2e_secret_001',
            id_token: exchangedJwt,
            expires_in: 7200,
          })
        );
        return;
      }
      if (grantType === 'refresh_token') {
        res.end(
          JSON.stringify({
            access_token: rotatedJwt,
            refresh_token: 'rt_e2e_secret_002',
            expires_in: 7200,
          })
        );
        return;
      }
    }

    if (req.url === '/backend-api/wham/usage') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          plan_type: 'pro',
          rate_limit: {
            allowed: true,
            limit_reached: false,
            primary_window: { used_percent: 15, limit_window_seconds: 18000, reset_after_seconds: 3600 },
          },
          credits: { has_credits: true, unlimited: false, balance: 50 },
        })
      );
      return;
    }

    if (req.url === '/backend-api/codex/responses') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'E2E Codex Ready' })}\n\n`
      );
      res.write(
        `event: response.completed\ndata: ${JSON.stringify({
          type: 'response.completed',
          response: { model: 'gpt-5.4', status: 'completed', usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } },
        })}\n\n`
      );
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  const mockInfo = await startServer(mockCodex);
  const tmpDir = makeTmpDir('kuro-codex-e2e-');
  const token = 'codex-e2e-admin-token';
  const app = createApp({
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ENABLE_SCHEDULER: 'false',
    ADMIN_TOKEN: token,
    DSH_URL: '',
    MODEL_GATEWAY_URL: '',
  });
  const baseUrl = (await startServer(app.server)).url;

  try {
    // 1. Presets include openai-codex-oauth protocol & 7 Codex sample models
    const presetsRes = await reqJson(baseUrl, '/api/model-gateway/presets', { token });
    assert.equal(presetsRes.status, 200);
    assert.ok(presetsRes.json.protocols.some((p) => p.id === 'openai-codex-oauth'));
    const codexPreset = presetsRes.json.presets.find((p) => p.id === 'openai-codex-oauth');
    assert.ok(codexPreset);
    assert.equal(codexPreset.defaultQuotaAdapterId, 'codex-wham-quota');
    const sampleIds = codexPreset.sampleModels.map((m) => m.id);
    for (const expected of [
      'gpt-5.4',
      'gpt-5.3-codex',
      'gpt-5.2-codex',
      'gpt-5.1-codex-max',
      'gpt-5.1-codex-mini',
      'gpt-5.6-luna',
      'gpt-6-luna',
    ]) {
      assert.ok(sampleIds.includes(expected), `missing sample model ${expected}`);
    }

    // 2. Parse endpoint validates ~/.codex/auth.json & returns masked oauthMeta without raw tokens
    const parseRes = await reqJson(baseUrl, '/api/model-gateway/codex-oauth/parse', {
      method: 'POST',
      token,
      body: {
        rawJson: JSON.stringify({
          tokens: { access_token: exchangedJwt, refresh_token: 'rt_never_leak' },
        }),
      },
    });
    assert.equal(parseRes.status, 200);
    assert.equal(parseRes.json.oauthMeta.configured, true);
    assert.equal(parseRes.json.oauthMeta.planType, 'pro');
    assert.ok(!parseRes.text.includes('rt_never_leak'));
    assert.ok(!parseRes.text.includes(exchangedJwt));

    // 3. Start PKCE session & exchange code in draft mode
    const startRes = await reqJson(baseUrl, '/api/model-gateway/codex-oauth/start', {
      method: 'POST',
      token,
      body: {},
    });
    assert.equal(startRes.status, 200);
    assert.ok(startRes.json.sessionId);
    assert.ok(startRes.json.authorizeUrl.includes('code_challenge='));

    const exchangeRes = await reqJson(baseUrl, '/api/model-gateway/codex-oauth/exchange', {
      method: 'POST',
      token,
      body: {
        sessionId: startRes.json.sessionId,
        callbackUrl: `http://localhost:1455/auth/callback?code=ac_e2e_123&state=${encodeURIComponent(startRes.json.state)}`,
        tokenUrl: `${mockInfo.url}/oauth/token`,
      },
    });
    assert.equal(exchangeRes.status, 200);
    assert.ok(exchangeRes.json.authBundleJson);
    assert.equal(exchangeRes.json.oauthMeta.planType, 'pro');

    // 4. Create Codex OAuth provider via REST API (with proxyUrl empty for local mock, then verify update proxyUrl)
    const createRes = await reqJson(baseUrl, '/api/model-gateway/providers', {
      method: 'POST',
      token,
      body: {
        id: 'prov_codex_e2e',
        name: 'My ChatGPT Codex',
        presetId: 'openai-codex-oauth',
        protocol: 'openai-codex-oauth',
        baseUrl: `${mockInfo.url}/backend-api/codex/responses`,
        apiKey: exchangeRes.json.authBundleJson,
      },
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.json.provider.hasApiKey, true);
    assert.equal(createRes.json.provider.oauthMeta.planType, 'pro');
    assert.ok(!createRes.text.includes('rt_e2e_secret_001'), 'provider response must never leak raw refresh token');
    assert.ok(!createRes.text.includes(exchangedJwt), 'provider response must never leak raw access token');

    // Verify ZERO plaintext OAuth tokens in SQLite
    const dbRow = app.db.db.prepare('SELECT api_key_ref, proxy_url FROM model_providers WHERE id = ?').get('prov_codex_e2e');
    assert.ok(dbRow.api_key_ref.startsWith('vault://'));
    assert.ok(!dbRow.api_key_ref.includes('rt_e2e_secret_001'));

    // 5. Test provider (hits wham/usage instead of /v1/models!)
    const testRes = await reqJson(baseUrl, '/api/model-gateway/providers/prov_codex_e2e/test', {
      method: 'POST',
      token,
      body: {},
    });
    assert.equal(testRes.status, 200);
    assert.equal(testRes.json.result.ok, true);
    assert.equal(testRes.json.result.quota.percentUsed, 15);

    // 6. Sync models (returns preset models cleanly without calling /v1/models)
    const syncRes = await reqJson(baseUrl, '/api/model-gateway/providers/prov_codex_e2e/models/sync', {
      method: 'POST',
      token,
      body: {},
    });
    assert.equal(syncRes.status, 200);
    assert.ok(syncRes.json.models.some((m) => m.modelId === 'gpt-5.4'));

    // 7. Force manual OAuth refresh via POST /providers/:id/refresh-oauth
    const refreshRes = await reqJson(baseUrl, '/api/model-gateway/providers/prov_codex_e2e/refresh-oauth', {
      method: 'POST',
      token,
      body: { tokenUrl: `${mockInfo.url}/oauth/token` },
    });
    assert.equal(refreshRes.status, 200);
    assert.equal(refreshRes.json.oauthMeta.planType, 'pro');
    assert.ok(!refreshRes.text.includes('rt_e2e_secret_002'));
    assert.ok(app.modelGateway.resolveSecretValue(dbRow.api_key_ref).includes('rt_e2e_secret_002'));

    // 8. Run streaming completion through ModelGateway manager
    const deltas = [];
    const streamOut = await app.modelGateway.streamCompletion(
      {
        providerId: 'prov_codex_e2e',
        modelId: 'gpt-5.4',
        messages: [{ role: 'user', content: 'Say hello' }],
      },
      (chunk) => {
        if (chunk.type === 'content' && chunk.delta) deltas.push(chunk.delta);
      }
    );
    assert.equal(deltas.join(''), 'E2E Codex Ready');
    assert.equal(streamOut.usage.totalTokens, 15);

    // 9. Update proxyUrl and verify persistence
    const updateProxyRes = await reqJson(baseUrl, '/api/model-gateway/providers/prov_codex_e2e', {
      method: 'PUT',
      token,
      body: { proxyUrl: 'http://127.0.0.1:7890' },
    });
    assert.equal(updateProxyRes.status, 200);
    assert.equal(updateProxyRes.json.provider.proxyUrl, 'http://127.0.0.1:7890');
  } finally {
    resetOfficialQuotaGuardState();
    await app.stop();
    await closeServer(mockCodex);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
