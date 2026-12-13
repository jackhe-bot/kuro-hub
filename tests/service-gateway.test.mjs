import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../server/config.mjs';
import { serializeCookie } from '../server/http-utils.mjs';
import { sanitizeNextPath } from '../server/auth.mjs';
import { createApp } from '../server/index.mjs';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function startEchoUpstream() {
  return new Promise((resolve) => {
    let lastUpgradeReq = null;
    const activeSockets = new Set();
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bodyText = Buffer.concat(chunks).toString('utf8');
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Upstream-Echo': 'yes',
        'Set-Cookie': ['app_from_upstream=1; Path=/', 'app_other=2; Path=/'],
      });
      res.end(
        JSON.stringify({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: bodyText,
        })
      );
    });

    server.on('upgrade', (req, socket, head) => {
      activeSockets.add(socket);
      socket.on('close', () => activeSockets.delete(socket));
      socket.on('end', () => socket.end());
      lastUpgradeReq = {
        url: req.url,
        headers: { ...req.headers },
      };
      const wsKey = String(req.headers['sec-websocket-key'] || '');
      const accept = crypto
        .createHash('sha1')
        .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n` +
          'X-Upstream-Ws: ok\r\n' +
          '\r\n'
      );
      if (head && head.length > 0) {
        socket.write(Buffer.concat([Buffer.from('ECHO:'), head]));
      }
      socket.on('data', (chunk) => {
        socket.write(Buffer.concat([Buffer.from('ECHO:'), chunk]));
      });
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        getLastUpgradeReq: () => lastUpgradeReq,
        close: () =>
          new Promise((done) => {
            for (const s of activeSockets) s.destroy();
            server.closeIdleConnections?.();
            server.closeAllConnections?.();
            server.close(done);
          }),
      });
    });
  });
}

function sendRawHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers: { Connection: 'close', ...headers },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function rawUpgradeHandshake(port, rawRequest, payloadToSend = '') {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(rawRequest);
    });
    let buffer = Buffer.alloc(0);
    let headersParsed = false;
    let headerText = '';
    let sentPayload = false;

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('WebSocket test timed out'));
    }, 5000);

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!headersParsed) {
        const sep = buffer.indexOf('\r\n\r\n');
        if (sep !== -1) {
          headersParsed = true;
          headerText = buffer.subarray(0, sep).toString('utf8');
          buffer = buffer.subarray(sep + 4);
          if (!headerText.startsWith('HTTP/1.1 101') || !payloadToSend) {
            clearTimeout(timer);
            socket.destroy();
            resolve({ headerText, body: buffer.toString('utf8') });
            return;
          }
          if (!sentPayload) {
            sentPayload = true;
            socket.write(payloadToSend);
          }
        }
      }
      if (headersParsed && payloadToSend && buffer.length >= Buffer.byteLength(`ECHO:${payloadToSend}`)) {
        clearTimeout(timer);
        const body = buffer.toString('utf8');
        socket.destroy();
        resolve({ headerText, body });
      }
    });

    socket.on('end', () => {
      clearTimeout(timer);
      resolve({ headerText: headerText || buffer.toString('utf8'), body: headersParsed ? buffer.toString('utf8') : '' });
    });

    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

test('Cross-subdomain cookie serialization, config parsing, and sanitizeNextPath', () => {
  const cfg = loadConfig({
    skipDotEnv: true,
    SESSION_COOKIE_DOMAIN: '  .Lab.Example.COM  ',
    GATEWAY_UPSTREAM_URL: 'http://192.168.31.11:18300/',
    LAN_AUTOLOGIN_URL: 'http://172.22.0.1:18090/',
  });
  assert.equal(cfg.auth.cookieDomain, '.lab.example.com');
  assert.equal(cfg.gateway.upstreamUrl, 'http://192.168.31.11:18300');
  assert.equal(cfg.gateway.lanAutologinUrl, 'http://172.22.0.1:18090');

  const badCfg = loadConfig({
    skipDotEnv: true,
    SESSION_COOKIE_DOMAIN: 'localhost',
  });
  assert.equal(badCfg.auth.cookieDomain, '');

  const cWithDomain = serializeCookie('homenet_session', 'tok123', {
    domain: '.lab.example.com',
    secure: true,
    maxAge: 3600,
  });
  assert.match(cWithDomain, /Domain=\.lab\.example\.com/);
  assert.match(cWithDomain, /HttpOnly/);
  assert.match(cWithDomain, /SameSite=Lax/);
  assert.match(cWithDomain, /Secure/);

  const cHostOnly = serializeCookie('homenet_session', 'tok123', { maxAge: 3600 });
  assert.ok(!cHostOnly.includes('Domain='));

  // Relative paths remain allowed
  assert.equal(sanitizeNextPath('/#settings'), '/#settings');
  assert.equal(sanitizeNextPath('/dashboard?tab=1'), '/dashboard?tab=1');

  // Without cookieDomain, external URLs are rejected
  assert.equal(sanitizeNextPath('https://istore.lab.example.com/cgi-bin/luci'), '/');

  // With cookieDomain, valid HTTPS subdomains & apex domain are allowed
  assert.equal(
    sanitizeNextPath('https://istore.lab.example.com/cgi-bin/luci?a=1#s', { cookieDomain: '.lab.example.com' }),
    'https://istore.lab.example.com/cgi-bin/luci?a=1#s'
  );
  assert.equal(
    sanitizeNextPath('https://lab.example.com/home', { cookieDomain: '.lab.example.com' }),
    'https://lab.example.com/home'
  );

  // Spoofed suffixes, non-https, credentials, javascript:, protocol-relative, CRLF are all rejected
  assert.equal(sanitizeNextPath('https://evillab.example.com/phish', { cookieDomain: '.lab.example.com' }), '/');
  assert.equal(sanitizeNextPath('https://lab.example.com.evil.com/', { cookieDomain: '.lab.example.com' }), '/');
  assert.equal(sanitizeNextPath('http://istore.lab.example.com/', { cookieDomain: '.lab.example.com' }), '/');
  assert.equal(sanitizeNextPath('https://user:pass@istore.lab.example.com/', { cookieDomain: '.lab.example.com' }), '/');
  assert.equal(sanitizeNextPath('javascript:alert(1)', { cookieDomain: '.lab.example.com' }), '/');
  assert.equal(sanitizeNextPath('//istore.lab.example.com/', { cookieDomain: '.lab.example.com' }), '/');
  assert.equal(sanitizeNextPath('https://istore.lab.example.com/\r\nX-Injected: 1', { cookieDomain: '.lab.example.com' }), '/');
});

test('Gateway routes CRUD, IconHub rename/delete sync, auth login/logout cross-subdomain cookies, and Host transparent proxy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-gw-test-'));
  const upstream = await startEchoUpstream();
  const lanAutologin = await startEchoUpstream();

  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: dir,
    DEMO_MODE: 'false',
    BASE_URL: 'https://hub.lab.example.com',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    SESSION_COOKIE_DOMAIN: '.lab.example.com',
    GATEWAY_UPSTREAM_URL: 'http://192.168.31.11:18300',
    LAN_AUTOLOGIN_URL: lanAutologin.url,
    ENABLE_SCHEDULER: 'false',
  });

  const { port } = await app.start();

  try {
    // 1. Login and verify cross-subdomain session cookie + safe next echo
    const loginRes = await sendRawHttp(port, {
      method: 'POST',
      path: '/api/auth/login',
      headers: {
        Host: 'hub.lab.example.com',
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
      },
      body: JSON.stringify({
        username: 'admin',
        password: 'TestPassword123!',
        next: 'https://istore.lab.example.com/cgi-bin/luci',
      }),
    });
    assert.equal(loginRes.status, 200);
    const loginJson = JSON.parse(loginRes.text);
    assert.equal(loginJson.ok, true);
    assert.equal(loginJson.next, 'https://istore.lab.example.com/cgi-bin/luci');

    const setCookies = Array.isArray(loginRes.headers['set-cookie'])
      ? loginRes.headers['set-cookie']
      : [loginRes.headers['set-cookie']].filter(Boolean);
    const sessionSetCookie = setCookies.find((c) => c.startsWith('homenet_session='));
    assert.ok(sessionSetCookie, 'login must set homenet_session cookie');
    assert.match(sessionSetCookie, /Domain=\.lab\.example\.com/);
    assert.match(sessionSetCookie, /Secure/);
    const sessionCookiePair = sessionSetCookie.split(';')[0];

    // 2. Gateway management API requires authentication
    const unauthRoutes = await sendRawHttp(port, {
      method: 'GET',
      path: '/api/gateway/routes',
      headers: { Host: 'hub.lab.example.com' },
    });
    assert.equal(unauthRoutes.status, 401);

    // 3. Validation errors on PUT /api/gateway/routes/:domain
    const badMode = await sendRawHttp(port, {
      method: 'PUT',
      path: '/api/gateway/routes/istore.lab.example.com',
      headers: {
        Host: 'hub.lab.example.com',
        Cookie: sessionCookiePair,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ authMode: 'invalid', upstreamUrl: upstream.url }),
    });
    assert.equal(badMode.status, 400);

    const missingUpstream = await sendRawHttp(port, {
      method: 'PUT',
      path: '/api/gateway/routes/istore.lab.example.com',
      headers: {
        Host: 'hub.lab.example.com',
        Cookie: sessionCookiePair,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ authMode: 'gateway', upstreamUrl: '' }),
    });
    assert.equal(missingUpstream.status, 400);

    // 4. Upload custom IconHub icon & bind it to gateway route
    const uploadIcon = await sendRawHttp(port, {
      method: 'POST',
      path: '/api/iconhub/icons',
      headers: {
        Host: 'hub.lab.example.com',
        Cookie: sessionCookiePair,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        slug: 'gw-istore-icon',
        name: 'iStoreOS',
        category: '设备管理',
        dataBase64: `data:image/png;base64,${TINY_PNG_B64}`,
      }),
    });
    assert.equal(uploadIcon.status, 201);

    const putRoute = await sendRawHttp(port, {
      method: 'PUT',
      path: '/api/gateway/routes/istore.lab.example.com',
      headers: {
        Host: 'hub.lab.example.com',
        Cookie: sessionCookiePair,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        serviceName: 'iStoreOS',
        upstreamUrl: `${upstream.url}/base`,
        authMode: 'gateway',
        tlsInsecure: false,
        useLanAutologin: false,
        icon: '/i/gw-istore-icon',
        enabled: true,
      }),
    });
    assert.equal(putRoute.status, 200);
    const savedRoute = JSON.parse(putRoute.text).route;
    assert.equal(savedRoute.domain, 'istore.lab.example.com');
    assert.equal(savedRoute.upstreamUrl, `${upstream.url}/base`);
    assert.equal(savedRoute.icon, '/i/gw-istore-icon');

    // Also create a route using LAN autologin and a bogus entry for Hub's own host
    const putLanRoute = await sendRawHttp(port, {
      method: 'PUT',
      path: '/api/gateway/routes/router.lab.example.com',
      headers: {
        Host: 'hub.lab.example.com',
        Cookie: sessionCookiePair,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        serviceName: 'Router',
        upstreamUrl: upstream.url,
        authMode: 'gateway',
        useLanAutologin: true,
        enabled: true,
      }),
    });
    assert.equal(putLanRoute.status, 200);

    app.db.upsertGatewayRoute({
      domain: 'hub.lab.example.com',
      serviceName: 'Self Loop Test',
      upstreamUrl: upstream.url,
      authMode: 'gateway',
      enabled: true,
    });

    // GET /api/gateway/routes returns config & list
    const listRes = await sendRawHttp(port, {
      method: 'GET',
      path: '/api/gateway/routes',
      headers: { Host: 'hub.lab.example.com', Cookie: sessionCookiePair },
    });
    assert.equal(listRes.status, 200);
    const listJson = JSON.parse(listRes.text);
    assert.equal(listJson.gatewayUpstreamUrl, 'http://192.168.31.11:18300');
    assert.equal(listJson.cookieDomain, '.lab.example.com');
    assert.equal(listJson.lanAutologinUrl, lanAutologin.url);
    assert.equal(listJson.lanAutologinConfigured, true);
    assert.ok(listJson.routes.some((r) => r.domain === 'istore.lab.example.com'));

    // 5. IconHub rename & delete sync gateway_routes.icon
    const renameIcon = await sendRawHttp(port, {
      method: 'PUT',
      path: '/api/iconhub/icons/gw-istore-icon',
      headers: {
        Host: 'hub.lab.example.com',
        Cookie: sessionCookiePair,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        newSlug: 'gw-istore-v2',
        name: 'iStoreOS v2',
        category: '设备管理',
      }),
    });
    assert.equal(renameIcon.status, 200);
    assert.equal(JSON.parse(renameIcon.text).gatewayUpdated, 1);
    assert.equal(app.db.getGatewayRoute('istore.lab.example.com').icon, '/i/gw-istore-v2');

    const deleteIcon = await sendRawHttp(port, {
      method: 'DELETE',
      path: '/api/iconhub/icons/gw-istore-v2',
      headers: { Host: 'hub.lab.example.com', Cookie: sessionCookiePair },
    });
    assert.equal(deleteIcon.status, 200);
    assert.equal(JSON.parse(deleteIcon.text).gatewayCleared, 1);
    assert.equal(app.db.getGatewayRoute('istore.lab.example.com').icon, '');

    // 6. Panel's own host must NEVER be intercepted by gateway even if present in gateway_routes
    const hubSelfRes = await sendRawHttp(port, {
      method: 'GET',
      path: '/api/auth/status',
      headers: { Host: 'hub.lab.example.com' },
    });
    assert.equal(hubSelfRes.status, 200);
    const hubSelfJson = JSON.parse(hubSelfRes.text);
    assert.equal(hubSelfJson.app.name, 'Kuro Hub');

    // 7. Unauthenticated browser request to proxied host -> 302 with safe next
    const unauthPage = await sendRawHttp(port, {
      method: 'GET',
      path: '/cgi-bin/luci?tab=net',
      headers: {
        Host: 'istore.lab.example.com',
        'X-Forwarded-Proto': 'https',
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      },
    });
    assert.equal(unauthPage.status, 302);
    assert.equal(unauthPage.headers['cache-control'], 'no-store');
    assert.equal(
      unauthPage.headers.location,
      `https://hub.lab.example.com/?next=${encodeURIComponent('https://istore.lab.example.com/cgi-bin/luci?tab=net')}`
    );

    // Unauthenticated API / XHR / POST request to proxied host -> 401 JSON
    const unauthApi = await sendRawHttp(port, {
      method: 'GET',
      path: '/api/data',
      headers: {
        Host: 'istore.lab.example.com',
        Accept: 'application/json',
      },
    });
    assert.equal(unauthApi.status, 401);
    assert.equal(JSON.parse(unauthApi.text).ok, false);

    const unauthXhr = await sendRawHttp(port, {
      method: 'GET',
      path: '/ajax',
      headers: {
        Host: 'istore.lab.example.com',
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    assert.equal(unauthXhr.status, 401);

    const unauthPost = await sendRawHttp(port, {
      method: 'POST',
      path: '/submit',
      headers: {
        Host: 'istore.lab.example.com',
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    assert.equal(unauthPost.status, 401);

    // 8. Authenticated transparent HTTP proxy: strips homenet_* cookies, preserves app cookies & headers, bypasses Hub CSRF
    const proxiedPost = await sendRawHttp(port, {
      method: 'POST',
      path: '/api/apply?dry=1',
      headers: {
        Host: 'istore.lab.example.com',
        'X-Forwarded-Proto': 'https',
        Origin: 'https://istore.lab.example.com',
        Cookie: `${sessionCookiePair}; homenet_oidc_tx=temp; app_sid=keep_me; theme=dark`,
        Authorization: 'Bearer upstream-app-token',
        'X-CSRF-Token': 'app-csrf-123',
        'X-Requested-With': 'XMLHttpRequest',
        Range: 'bytes=0-15',
        'Accept-Encoding': 'gzip, br',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ hello: 'world' }),
    });
    assert.equal(proxiedPost.status, 200);
    assert.equal(proxiedPost.headers['x-upstream-echo'], 'yes');
    assert.deepEqual(proxiedPost.headers['set-cookie'], [
      'app_from_upstream=1; Path=/',
      'app_other=2; Path=/',
    ]);
    const echo = JSON.parse(proxiedPost.text);
    assert.equal(echo.method, 'POST');
    assert.equal(echo.url, '/base/api/apply?dry=1');
    assert.equal(echo.headers.cookie, 'app_sid=keep_me; theme=dark');
    assert.equal(echo.headers.authorization, 'Bearer upstream-app-token');
    assert.equal(echo.headers['x-csrf-token'], 'app-csrf-123');
    assert.equal(echo.headers['x-requested-with'], 'XMLHttpRequest');
    assert.equal(echo.headers.range, 'bytes=0-15');
    assert.equal(echo.headers['accept-encoding'], 'gzip, br');
    assert.equal(echo.headers['x-homenet-user'], 'admin');
    assert.equal(echo.headers['x-forwarded-host'], 'istore.lab.example.com');
    assert.equal(echo.headers['x-forwarded-proto'], 'https');
    assert.ok(echo.headers['x-forwarded-for']);
    assert.equal(echo.body, JSON.stringify({ hello: 'world' }));

    // 9. LAN Autologin route targets lanAutologinUrl and sets Host & X-Forwarded-Host to incoming domain
    const lanRes = await sendRawHttp(port, {
      method: 'GET',
      path: '/login-check',
      headers: {
        Host: 'router.lab.example.com',
        Cookie: sessionCookiePair,
      },
    });
    assert.equal(lanRes.status, 200);
    const lanEcho = JSON.parse(lanRes.text);
    assert.equal(lanEcho.headers.host, 'router.lab.example.com');
    assert.equal(lanEcho.headers['x-forwarded-host'], 'router.lab.example.com');
    assert.equal(lanEcho.headers['x-homenet-user'], 'admin');

    // 10. WebSocket upgrade: unauthenticated returns 401; authenticated upgrades and strips homenet_* cookies
    const wsKey = crypto.randomBytes(16).toString('base64');
    const unauthWs = await rawUpgradeHandshake(
      port,
      `GET /ws/live HTTP/1.1\r\nHost: istore.lab.example.com\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${wsKey}\r\nSec-WebSocket-Version: 13\r\n\r\n`
    );
    assert.match(unauthWs.headerText, /^HTTP\/1\.1 401 /);

    const authWs = await rawUpgradeHandshake(
      port,
      `GET /ws/live?chan=1 HTTP/1.1\r\n` +
        `Host: istore.lab.example.com\r\n` +
        `Upgrade: websocket\r\n` +
        `Connection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${wsKey}\r\n` +
        `Sec-WebSocket-Version: 13\r\n` +
        `Cookie: ${sessionCookiePair}; ws_app_cookie=ok42\r\n` +
        `Authorization: Bearer ws-token\r\n\r\n`,
      'ping-frame'
    );
    assert.match(authWs.headerText, /^HTTP\/1\.1 101 /);
    assert.match(authWs.headerText, /X-Upstream-Ws: ok/i);
    assert.equal(authWs.body, 'ECHO:ping-frame');
    const wsUpstreamReq = upstream.getLastUpgradeReq();
    assert.equal(wsUpstreamReq.url, '/base/ws/live?chan=1');
    assert.equal(wsUpstreamReq.headers.cookie, 'ws_app_cookie=ok42');
    assert.equal(wsUpstreamReq.headers.authorization, 'Bearer ws-token');
    assert.equal(wsUpstreamReq.headers['x-homenet-user'], 'admin');

    // 11. Unreachable upstream returns 502 cleanly
    const deadServer = http.createServer();
    await new Promise((r) => deadServer.listen(0, '127.0.0.1', r));
    const deadPort = deadServer.address().port;
    await new Promise((r) => deadServer.close(r));
    app.db.upsertGatewayRoute({
      domain: 'down.lab.example.com',
      serviceName: 'Down Service',
      upstreamUrl: `http://127.0.0.1:${deadPort}`,
      authMode: 'gateway',
      enabled: true,
    });
    const downRes = await sendRawHttp(port, {
      method: 'GET',
      path: '/',
      headers: { Host: 'down.lab.example.com', Cookie: sessionCookiePair },
    });
    assert.equal(downRes.status, 502);

    // 11b. Portal proxy metadata & live TCP status probe (/api/portal/status)
    const unauthPortalStatus = await sendRawHttp(port, {
      method: 'GET',
      path: '/api/portal/status',
      headers: { Host: 'hub.lab.example.com' },
    });
    assert.equal(unauthPortalStatus.status, 401);

    const savePortalRes = await sendRawHttp(port, {
      method: 'PUT',
      path: '/api/portal',
      headers: {
        Host: 'hub.lab.example.com',
        Cookie: sessionCookiePair,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        revision: 0,
        groups: [{ id: 'g-main', name: '常用服务' }],
        services: [
          {
            id: 'svc-up',
            name: 'iStoreOS',
            href: 'https://istore.lab.example.com/',
            groupId: 'g-main',
            icon: '',
            pinned: true,
            useBackendProxy: true,
            proxyDomain: 'istore.lab.example.com',
          },
          {
            id: 'svc-down',
            name: 'Offline Direct',
            href: `http://127.0.0.1:${deadPort}/`,
            groupId: 'g-main',
            icon: '',
            pinned: false,
            useBackendProxy: false,
          },
        ],
      }),
    });
    assert.equal(savePortalRes.status, 200);
    const savedPortal = JSON.parse(savePortalRes.text);
    assert.equal(savedPortal.services[0].useBackendProxy, true);
    assert.equal(savedPortal.services[0].proxyDomain, 'istore.lab.example.com');
    assert.equal(savedPortal.services[1].useBackendProxy, undefined);

    const statusRes = await sendRawHttp(port, {
      method: 'GET',
      path: '/api/portal/status?refresh=1',
      headers: { Host: 'hub.lab.example.com', Cookie: sessionCookiePair },
    });
    assert.equal(statusRes.status, 200);
    const statusJson = JSON.parse(statusRes.text);
    assert.equal(statusJson.statuses['svc-up']?.online, true);
    assert.equal(typeof statusJson.statuses['svc-up']?.latencyMs, 'number');
    assert.equal(statusJson.statuses['svc-down']?.online, false);

    // 12. DELETE /api/gateway/routes/:domain
    const delRoute = await sendRawHttp(port, {
      method: 'DELETE',
      path: '/api/gateway/routes/down.lab.example.com',
      headers: { Host: 'hub.lab.example.com', Cookie: sessionCookiePair },
    });
    assert.equal(delRoute.status, 200);
    assert.equal(app.db.getGatewayRoute('down.lab.example.com'), null);

    // 13. Logout clears BOTH host-only and cross-subdomain cookies
    const logoutRes = await sendRawHttp(port, {
      method: 'POST',
      path: '/api/auth/logout',
      headers: { Host: 'hub.lab.example.com', Cookie: sessionCookiePair },
    });
    assert.equal(logoutRes.status, 200);
    const clearCookies = Array.isArray(logoutRes.headers['set-cookie'])
      ? logoutRes.headers['set-cookie']
      : [logoutRes.headers['set-cookie']].filter(Boolean);
    assert.equal(clearCookies.length, 2, 'logout must clear both host-only and domain cookies');
    assert.ok(clearCookies.some((c) => c.includes('Max-Age=0') && !c.includes('Domain=')));
    assert.ok(clearCookies.some((c) => c.includes('Max-Age=0') && c.includes('Domain=.lab.example.com')));
  } finally {
    await app.stop();
    await upstream.close();
    await lanAutologin.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
