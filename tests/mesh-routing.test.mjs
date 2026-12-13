import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeCidr, normalizeRules, containsIp, buildRuleState, predictAddress, previewTarget, compileDomainPolicies, matchingDomain } from '../server/mesh-routing.mjs';
import { createApp } from '../server/index.mjs';

const node = { id: '7', name: 'company', online: true, ipAddresses: ['100.64.0.7'], availableRoutes: ['10.0.0.0/8'], approvedRoutes: ['10.0.0.0/8'] };
test('canonical IPv4/IPv6, boundary matching, invalid and default routes', () => {
  assert.equal(normalizeCidr('10.8.4.12/8'), '10.0.0.0/8');
  assert.equal(normalizeCidr('2001:db8:1::abcd/32'), '2001:db8::/32');
  assert.equal(normalizeCidr('::ffff:192.0.2.1/128'), '::ffff:c000:201/128');
  assert.ok(containsIp('10.0.0.0/8', '10.255.255.255'));
  assert.ok(!containsIp('10.0.0.0/8', '11.0.0.0'));
  assert.ok(containsIp('2001:db8::/32', '2001:db8:ffff::1'));
  assert.ok(!containsIp('2001:db8::/32', '2001:db9::1'));
  assert.ok(!containsIp('::/0', '10.0.0.1'));
  for (const cidr of ['10.0.0.0/33', '1.2.3.4', 'garbage/8', '::/129', '10.0.0.0/-1']) assert.throws(() => normalizeCidr(cidr));
  assert.throws(() => normalizeRules([{ cidr: '0.0.0.1/0', enabled: true, domains: [] }]));
  assert.throws(() => normalizeRules([{ cidr: '::/0', enabled: true, domains: [] }]));
});
test('rules validate domains and duplicates after network normalization', () => {
  const rule = { cidr: '10.0.0.0/8', enabled: true, domains: ['*.Corp.Example.Net.'], label: '公司' };
  assert.deepEqual(normalizeRules([rule])[0].domains, ['corp.example.net']);
  assert.throws(() => normalizeRules([rule, { ...rule, cidr: '10.8.0.0/8' }]));
  for (const domain of ['https://gitlab.corp.example.net', 'a.com/path', 'bad;curl.com', '1.1.1.1', '-bad.com']) assert.throws(() => normalizeRules([{ ...rule, domains: [domain] }]));
});
test('control-plane status distinguishes missing advertisement, approval and offline', () => {
  assert.equal(buildRuleState(node).rules[0].status, 'distributed');
  assert.equal(buildRuleState({ ...node, online: false }).rules[0].status, 'offline');
  assert.equal(buildRuleState({ ...node, approvedRoutes: [] }).rules[0].status, 'unapproved');
  assert.equal(buildRuleState({ ...node, availableRoutes: [] }).rules[0].status, 'unadvertised');
  assert.notEqual(buildRuleState(node).revision, buildRuleState({ ...node, approvedRoutes: [] }).revision);
});
test('prediction: company, public, longest-prefix, duplicate gateways, peer and unpublished route', () => {
  assert.equal(predictAddress('10.0.3.222', [node]).kind, 'mesh');
  assert.equal(predictAddress('1.1.1.1', [node]).kind, 'default');
  assert.equal(predictAddress('100.64.0.7', [node]).kind, 'peer');
  const narrow = { ...node, id: '8', availableRoutes: ['10.200.0.0/16'], approvedRoutes: ['10.200.0.0/16'] };
  assert.equal(predictAddress('10.200.0.52', [node, narrow]).matches[0].nodeId, '8');
  assert.equal(predictAddress('10.200.0.52', [narrow, { ...narrow, id: '9' }]).matches.length, 2);
  const pending = predictAddress('10.200.0.52', [{ ...node, availableRoutes: [] }]);
  assert.equal(pending.kind, 'default'); assert.equal(pending.pending.length, 1);
});
test('DNS mixed A/AAAA answers are matched independently; failures are actionable', async () => {
  const result = await previewTarget('gitlab.corp.example.net', [node], { resolve4: async () => ['10.200.0.52', '203.0.113.10'], resolve6: async () => ['2001:4860::8888'] });
  assert.deepEqual(result.answers.map((r) => r.kind), ['mesh', 'default', 'default']);
  await assert.rejects(previewTarget('invalid.example', [], { resolve4: async () => { throw Error(); }, resolve6: async () => { throw Error(); } }), /未返回/);
});
test('domain policies compile approved private subnets, reject conflicts/public routes and match suffix boundaries', () => {
  const rule = { cidr: '10.0.0.0/8', domains: ['corp.example.net'], enabled: true };
  assert.deepEqual(compileDomainPolicies([node], [{ nodeId: '7', rules: [rule] }]), { 'corp.example.net': ['1.1.1.1', '1.0.0.1'] });
  assert.deepEqual(compileDomainPolicies([{ ...node, approvedRoutes: [] }], [{ nodeId: '7', rules: [rule] }]), {});
  assert.throws(() => normalizeRules([{ ...rule, cidr: '8.8.8.8/32' }]), /私有网段/);
  assert.throws(() => normalizeRules([{ ...rule, nameservers: ['127.0.0.1'] }]), /DNS/);
  assert.throws(() => compileDomainPolicies([node, { ...node, id: '8' }], [{ nodeId: '7', rules: [rule] }, { nodeId: '8', rules: [{ ...rule, nameservers: ['10.8.0.53'] }] }]), /冲突/);
  assert.equal(matchingDomain('gitlab.corp.example.net', { 'corp.example.net': [], 'gitlab.corp.example.net': [] }), 'gitlab.corp.example.net');
  assert.equal(matchingDomain('evil-corp.example.net', { 'corp.example.net': [] }), null);
});
test('authenticated saves preserve exits, persist annotations, reject stale revisions and failed upstream writes', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-rules-'));
  const app = createApp({ skipDotEnv: true, PORT: 0, HOST: '127.0.0.1', DATA_DIR: dataDir, DEMO_MODE: 'true', ADMIN_TOKEN: 'mesh-routing-test-token', ENABLE_SCHEDULER: 'false' });
  const { port } = await app.start();
  const base = `http://127.0.0.1:${port}`;
  const endpoint = '/api/mesh/nodes/7/routing-rules';
  app.headscale._demoNodes = [{ ...node, approvedRoutes: [...node.approvedRoutes, '0.0.0.0/0', '::/0'] }];
  const setup = await fetch(base + '/api/auth/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'routing-test', password: 'routing-test-password' }) });
  assert.equal(setup.status, 201);
  const cookie = setup.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
  const headers = { Cookie: cookie, 'Content-Type': 'application/json' };
  const get = async () => (await fetch(base + endpoint, { headers })).json();
  const save = async (body, extra = {}) => fetch(base + endpoint, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });
  try {
    assert.equal((await fetch(base + endpoint)).status, 401);
    assert.equal((await fetch(base + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
    const before = await get();
    const body = { revision: before.revision, dnsRevision: before.dns.revision, rules: before.rules.map((r) => ({ ...r, label: '公司', domains: ['corp.example.net'] })) };
    assert.equal((await save(body, { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await save({ ...body, rules: [...body.rules, { cidr: '10.8.1.1/16', enabled: true, domains: [] }] })).status, 200);
    assert.deepEqual(app.headscale._demoNodes[0].approvedRoutes, ['0.0.0.0/0', '::/0', '10.0.0.0/8', '10.8.0.0/16']);
    assert.equal((await get()).rules[0].domains[0], 'corp.example.net');
    assert.deepEqual((await app.headscaleDns.status()).effective, { 'corp.example.net': ['1.1.1.1', '1.0.0.1'] });
    assert.equal((await get()).rules[0].domainStatus, 'applied');
    assert.equal((await get()).rules.find((r) => r.cidr === '10.8.0.0/16').status, 'unadvertised');
    assert.equal((await save(body)).status, 409);
    const legacy = async (routes) => fetch(base + '/api/mesh/nodes/7/approve-routes', { method: 'POST', headers, body: JSON.stringify({ routes }) });
    assert.equal((await legacy(['0.0.0.0/0', '::/0'])).status, 200);
    assert.deepEqual((await app.headscaleDns.status()).effective, {});
    assert.equal((await legacy(['0.0.0.0/0', '::/0', '10.0.0.0/8', '10.8.0.0/16'])).status, 200);
    assert.deepEqual((await app.headscaleDns.status()).effective, { 'corp.example.net': ['1.1.1.1', '1.0.0.1'] });
    const latest = await get();
    assert.equal((await save({ revision: latest.revision, dnsRevision: latest.dns.revision, rules: [{ cidr: '10.0.0.0/8', domains: [], enabled: false }] })).status, 200);
    assert.deepEqual(app.headscale._demoNodes[0].approvedRoutes, ['0.0.0.0/0', '::/0']);
    assert.deepEqual((await app.headscaleDns.status()).effective, {});
    const persisted = app.db.getMeshRoutingRules('7');
    const dnsBefore = await get();
    const originalApply = app.headscaleDns.apply.bind(app.headscaleDns);
    app.headscaleDns.apply = async () => { throw Object.assign(new Error('DNS apply failed'), { statusCode: 502 }); };
    assert.equal((await save({ revision: dnsBefore.revision, dnsRevision: dnsBefore.dns.revision, rules: body.rules })).status, 502);
    assert.deepEqual(app.headscale._demoNodes[0].approvedRoutes, ['0.0.0.0/0', '::/0']);
    assert.deepEqual(app.db.getMeshRoutingRules('7'), persisted);
    app.headscaleDns.apply = originalApply;
    app.headscale.approveRoutes = async () => { throw Error('upstream unavailable'); };
    const now = await get();
    assert.equal((await save({ revision: now.revision, rules: [{ cidr: '10.0.0.0/8', domains: [], enabled: true }] })).status, 500);
    assert.deepEqual(app.db.getMeshRoutingRules('7'), persisted);
  } finally { await app.stop(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});
