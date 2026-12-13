import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../server/config.mjs';
import { HubDatabase } from '../server/db.mjs';
import { OpenLuckyAdapter } from '../server/adapters/openlucky.mjs';
import { HubScheduler } from '../server/scheduler.mjs';

function startMockOpenLucky(items) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/api/v1/auth/login') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'openlucky_session=mock-session-token; Path=/; HttpOnly',
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url.startsWith('/api/v1/access-logs')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ items }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

test('OpenLucky access log filter drops 101 upgrade disconnects and benign probe 404s while preserving real faults and WAF/403/401', async () => {
  const now = new Date().toISOString();
  const mockItems = [
    // 101 WebSocket / HTTP Upgrade normal disconnects (must be filtered)
    {
      id: 'ws-headscale-ts2021',
      createdAt: now,
      host: 'hs.lab.example.com',
      method: 'POST',
      path: '/ts2021',
      status: 101,
      failed: 1,
      error: '升级隧道中断',
      clientIp: '203.0.113.10',
    },
    {
      id: 'ws-headscale-derp',
      createdAt: now,
      host: 'hs.lab.example.com',
      method: 'GET',
      path: '/derp',
      statusCode: 101,
      failed: true,
      error: '升级隧道中断',
      clientIp: '203.0.113.10',
    },
    {
      id: 'ws-bitwarden-hub',
      createdAt: now,
      host: 'bw.lab.example.com',
      method: 'GET',
      path: '/notifications/hub',
      statusCode: 101,
      failed: 1,
      error: '升级隧道中断',
      clientIp: '203.0.113.11',
    },

    // Benign crawler / probe 404s (must be filtered)
    {
      id: 'benign-favicon-get',
      createdAt: now,
      host: 'app.lab.example.com',
      method: 'GET',
      path: '/favicon.ico',
      statusCode: 404,
      error: '',
    },
    {
      id: 'benign-favicon-head',
      createdAt: now,
      host: 'app.lab.example.com',
      method: 'HEAD',
      path: '/favicon.ico?v=2',
      statusCode: 404,
      error: 'HTTP 404',
    },
    {
      id: 'benign-robots',
      createdAt: now,
      host: 'app.lab.example.com',
      method: 'GET',
      path: '/robots.txt',
      statusCode: 404,
      error: '404 Not Found',
    },
    {
      id: 'benign-sitemap',
      createdAt: now,
      host: 'app.lab.example.com',
      method: 'GET',
      path: '/sitemap.xml',
      statusCode: 404,
      error: '',
    },
    {
      id: 'benign-metrics',
      createdAt: now,
      host: 'app.lab.example.com',
      method: 'GET',
      path: '/-/metrics',
      statusCode: 404,
      error: '上游返回 404',
    },
    {
      id: 'benign-ping-response',
      createdAt: now,
      host: 'hs.lab.example.com',
      method: 'GET',
      path: '/machine/ping-response',
      statusCode: 404,
      error: '',
    },
    {
      id: 'benign-luci-protocol-directip',
      createdAt: now,
      host: 'istore.lab.example.com',
      method: 'GET',
      path: '/luci-static/resources/protocol/directip.js',
      statusCode: 404,
      error: '上游返回 HTTP 404',
    },
    {
      id: 'benign-luci-protocol-mbim',
      createdAt: now,
      host: 'istore.lab.example.com',
      method: 'GET',
      path: '/luci-static/resources/protocol/mbim.js',
      statusCode: 404,
      error: '上游返回 HTTP 404',
    },
    {
      id: 'benign-luci-protocol-wwan',
      createdAt: now,
      host: 'istore.lab.example.com',
      method: 'GET',
      path: '/luci-static/resources/protocol/wwan.js',
      statusCode: 404,
      error: '上游返回 HTTP 404',
    },

    // Real errors & security events (must NEVER be filtered)
    {
      id: 'real-502',
      createdAt: now,
      host: 'nas.lab.example.com',
      method: 'GET',
      path: '/-/metrics',
      statusCode: 502,
      failed: true,
      error: 'connection refused',
    },
    {
      id: 'real-403-waf',
      createdAt: now,
      host: 'blog.lab.example.com',
      method: 'GET',
      path: '/robots.txt',
      statusCode: 403,
      viaWaf: true,
      error: 'Blocked by WAF',
    },
    {
      id: 'real-403-plain',
      createdAt: now,
      host: 'admin.lab.example.com',
      method: 'GET',
      path: '/.env',
      statusCode: 403,
      viaWaf: false,
      error: 'Forbidden',
    },
    {
      id: 'real-401',
      createdAt: now,
      host: 'api.lab.example.com',
      method: 'GET',
      path: '/api/v1/secret',
      statusCode: 401,
      error: 'Unauthorized',
    },
    {
      id: 'real-404-app',
      createdAt: now,
      host: 'app.lab.example.com',
      method: 'GET',
      path: '/api/v1/missing-endpoint',
      statusCode: 404,
      error: '',
    },
    {
      id: 'real-404-post-robots',
      createdAt: now,
      host: 'app.lab.example.com',
      method: 'POST',
      path: '/robots.txt',
      statusCode: 404,
      error: '',
    },
    {
      id: 'real-404-waf',
      createdAt: now,
      host: 'app.lab.example.com',
      method: 'GET',
      path: '/robots.txt',
      statusCode: 404,
      viaWaf: true,
      error: '',
    },
  ];

  const mock = await startMockOpenLucky(mockItems);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-ol-filter-'));

  try {
    const config = loadConfig({
      skipDotEnv: true,
      DATA_DIR: dir,
      DEMO_MODE: 'false',
      OPENLUCKY_URL: mock.url,
      ENABLE_SCHEDULER: 'false',
    });

    const adapter = new OpenLuckyAdapter(config);
    const logs = await adapter.getAccessLogs({ hours: 24, limit: 100 });
    const keys = logs.map((item) => item.dedupeKey);

    assert.deepEqual(keys, [
      'real-502',
      'real-403-waf',
      'real-403-plain',
      'real-401',
      'real-404-app',
      'real-404-post-robots',
      'real-404-waf',
    ]);

    // Also verify end-to-end scheduler ingestion into security_events
    const db = new HubDatabase(config);
    try {
      const scheduler = new HubScheduler(config, db, { openlucky: adapter });
      const res = await scheduler.ingestExternalAnomalies({ hours: 24, force: true });
      assert.equal(res.ingestedOpenlucky, 7);

      const events = db.listSecurityEvents({ hours: 24, limit: 50 }).items;
      const storedKeys = new Set(events.map((e) => e.dedupeKey));
      assert.ok(storedKeys.has('real-502'));
      assert.ok(storedKeys.has('real-403-waf'));
      assert.ok(storedKeys.has('real-403-plain'));
      assert.ok(storedKeys.has('real-401'));
      assert.ok(storedKeys.has('real-404-app'));
      assert.ok(!storedKeys.has('ws-headscale-ts2021'));
      assert.ok(!storedKeys.has('ws-headscale-derp'));
      assert.ok(!storedKeys.has('ws-bitwarden-hub'));
      assert.ok(!storedKeys.has('benign-favicon-head'));
      assert.ok(!storedKeys.has('benign-robots'));
      assert.ok(!storedKeys.has('benign-sitemap'));
      assert.ok(!storedKeys.has('benign-metrics'));
      assert.ok(!storedKeys.has('benign-ping-response'));
    } finally {
      db.close();
    }
  } finally {
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
