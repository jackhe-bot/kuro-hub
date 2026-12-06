import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HubDatabase } from '../server/db.mjs';
import { buildClashYaml } from '../server/clash-builder.mjs';
import { normalizeRuleTemplate, normalizeRuleGroup, normalizeSourceUrl } from '../server/rule-templates.mjs';
import { inspectRuleSource, validateRuleSources } from '../server/rule-source-validation.mjs';
import { createApp } from '../server/index.mjs';

const remoteSource = { name: '公共规则', url: 'https://raw.githubusercontent.com/example/rules/main/direct.list', behavior: 'classical', format: 'text', action: 'DIRECT' };
const validated = (source = remoteSource) => [{ ...source, checkedAt: new Date().toISOString(), ruleCount: 1 }];
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-rule-template-'));
  t.after(() => { assert.ok(path.resolve(dir).startsWith(path.join(path.resolve(os.tmpdir()), 'homenet-rule-template-'))); fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}
function database(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-rule-template-'));
  const db = new HubDatabase({ dataDir, dbPath: path.join(dataDir, 'test.sqlite'), probeIntervalMin: 15, openlucky: {}, headscale: {} });
  t.after(() => {
    db.close();
    assert.ok(path.resolve(dataDir).startsWith(path.join(path.resolve(os.tmpdir()), 'homenet-rule-template-')));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return db;
}

test('group and template validation normalizes domains, validates networks, and rejects injection and non-GitHub sources', () => {
  const value = normalizeRuleTemplate({ name: '模板', directDomains: ['*.EXAMPLE.com', 'example.com'], directCidrs: ['2001:db8::/32'], groupIds: ['grp_one', 'grp_one'] });
  assert.deepEqual(value.directDomains, ['example.com']); assert.deepEqual(value.groupIds, ['grp_one']);
  for (const input of [{ directDomains: ['evil.com\n  - MATCH,DIRECT'] }, { directCidrs: ['192.0.2.0/99'] }, { groupIds: ['../bad'] }]) assert.throws(() => normalizeRuleTemplate({ name: '模板', ...input }));
  assert.equal(normalizeSourceUrl('https://github.com/example/rules/blob/main/direct.list'), remoteSource.url);
  for (const url of ['http://127.0.0.1/x', 'https://localhost/x', 'https://github.com/example/rules', 'https://cdn.jsdelivr.net/npm/package']) assert.throws(() => normalizeSourceUrl(url));
  assert.throws(() => normalizeRuleGroup({ name: '空分组', kind: 'direct' }));
});

test('source validation rejects HTML, empty files, wrong formats, invalid networks and unsafe redirects', async () => {
  assert.equal(inspectRuleSource('# comment\nDOMAIN-SUFFIX,example.com\n', remoteSource).ruleCount, 1);
  assert.equal(inspectRuleSource('payload:\n - "DOMAIN-SUFFIX,example.com"\n', { ...remoteSource, format: 'yaml' }).ruleCount, 1);
  for (const text of ['', '# empty', '<html>error</html>', '{"error":true}', 'bad,example.com', 'IP-CIDR,192.0.2.0/99']) assert.throws(() => inspectRuleSource(text, remoteSource));
  await assert.rejects(validateRuleSources([remoteSource], async () => new Response('', { status: 302, headers: { location: 'http://127.0.0.1/private' } })));
  await assert.rejects(validateRuleSources([remoteSource], async () => new Response('missing', { status: 404 })));
  const sources = await validateRuleSources([remoteSource], async () => new Response('DOMAIN-SUFFIX,example.com\n'));
  assert.equal(sources[0].ruleCount, 1); assert.ok(sources[0].checkedAt);
});

test('groups compose independently, persist, and cannot be removed while referenced', (t) => {
  const db = database(t);
  db.updateSettings({ customDirectDomains: ['legacy.example'] });
  const company = db.createRuleGroup({ name: '公司', directDomains: ['corp.example'] });
  const home = db.createRuleGroup({ name: '家庭', directDomains: ['home.example'], directCidrs: ['198.51.100.0/24'] });
  const github = db.createRuleGroup({ name: 'GitHub', kind: 'remote', remoteSources: [remoteSource] }, validated());
  const template = db.createRuleTemplate({ name: '公司和公共规则', groupIds: [company.id, github.id] });
  assert.deepEqual(template.directDomains, ['corp.example']); assert.equal(template.remoteSources.length, 1);
  const node = { id: 'fixture', name: 'Fixture', domain: 'proxy.example', port: 443, protocol: 'vless', tls: false, enabled: true, staticCredential: '11111111-1111-4111-8111-111111111111', credentialMode: 'node_static' };
  const sub = db.createSubscription({ name: '订阅', ruleTemplate: template.id });
  let yaml = buildClashYaml(sub, [node], db.getSettings(), db.listRuleTemplates());
  assert.ok(yaml.includes('DOMAIN-SUFFIX,corp.example,DIRECT')); assert.ok(!yaml.includes('DOMAIN-SUFFIX,home.example,DIRECT')); assert.ok(!yaml.includes('legacy.example'));
  assert.ok(yaml.includes(`RULE-SET,${github.id}_0,DIRECT`));
  assert.throws(() => db.deleteRuleGroup(company.id), /使用/); assert.throws(() => db.deleteRuleTemplate(template.id), /不能删除/);
  db.updateRuleGroup(company.id, { directDomains: ['new.corp.example'] });
  yaml = buildClashYaml(sub, [node], db.getSettings(), db.listRuleTemplates());
  assert.ok(yaml.includes('DOMAIN-SUFFIX,new.corp.example,DIRECT')); assert.ok(!yaml.includes('DOMAIN-SUFFIX,corp.example,DIRECT'));
  const expanded = db.updateRuleTemplate(template.id, { groupIds: [company.id, home.id, github.id] });
  yaml = buildClashYaml(sub, [node], db.getSettings(), db.listRuleTemplates());
  assert.ok(yaml.includes('IP-CIDR,198.51.100.0/24,DIRECT,no-resolve')); assert.equal(expanded.groupIds.length, 3);
  assert.throws(() => db.createSubscription({ name: '坏引用', ruleTemplate: 'missing' }));
  db.updateSettings({ defaultRuleTemplate: template.id }); assert.equal(db.createSubscription({ name: '默认' }).ruleTemplate, template.id);
  assert.throws(() => db.deleteRuleTemplate('standard'));
  const second = new HubDatabase(db.config);
  try {
    assert.equal(second.getRuleTemplate(template.id).groupIds.length, 3);
  } finally {
    second.close();
  }
});

test('conflicting sources are rejected before template save or referenced group edits', (t) => {
  const db = database(t);
  const one = db.createRuleGroup({ name: '来源一', kind: 'remote', remoteSources: [remoteSource] }, validated());
  const other = { ...remoteSource, action: 'PROXY' };
  const two = db.createRuleGroup({ name: '来源二', kind: 'remote', remoteSources: [other] }, validated(other));
  assert.throws(() => db.createRuleTemplate({ name: '冲突组合', groupIds: [one.id, two.id] }), /不同策略/);
  const copy = db.createRuleGroup({ name: '来源副本', kind: 'remote', remoteSources: [remoteSource] }, validated());
  db.createRuleTemplate({ name: '去重组合', groupIds: [one.id, copy.id] });
  assert.throws(() => db.updateRuleGroup(copy.id, { remoteSources: [other] }, validated(other)), /不同策略/);
  assert.equal(db.getRuleGroup(copy.id).remoteSources[0].action, 'DIRECT');
});

test('authenticated API: group -> template -> subscription -> refreshed YAML, default selection, deletion guards', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homenet-rule-template-')), token = 'routing-template-test-admin';
  const app = createApp({ skipDotEnv: true, PORT: 0, HOST: '127.0.0.1', DATA_DIR: dataDir, DEMO_MODE: 'false', ADMIN_TOKEN: token, WEBHOOK_SECRET: 'test-only', ENABLE_SCHEDULER: 'false' });
  const { port } = await app.start();
  t.after(async () => {
    await app.stop();
    assert.ok(path.resolve(dataDir).startsWith(path.join(path.resolve(os.tmpdir()), 'homenet-rule-template-')));
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const base = `http://127.0.0.1:${port}`, originalFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => String(url).startsWith('https://raw.githubusercontent.com/example/') ? Promise.resolve(new Response('DOMAIN-SUFFIX,public.example\n')) : originalFetch(url, options);
  t.after(() => { globalThis.fetch = originalFetch; });
  const api = async (url, method = 'GET', body, auth = true) => {
    const response = await fetch(base + url, { method, headers: { ...(auth ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json() };
  };
  assert.equal((await api('/api/rule-groups', 'GET', undefined, false)).status, 401);
  const created = await api('/api/rule-groups', 'POST', { name: '公司测试', directDomains: ['corp.example'] }); assert.equal(created.status, 201); const group = created.data.group;
  const remote = await api('/api/rule-groups', 'POST', { name: 'GitHub 测试', kind: 'remote', remoteSources: [remoteSource] }); assert.equal(remote.status, 201); assert.equal(remote.data.group.remoteSources[0].ruleCount, 1);
  assert.equal((await api('/api/rule-groups', 'POST', { name: '坏源', kind: 'remote', remoteSources: [{ ...remoteSource, url: 'https://localhost/private' }] })).status, 400);
  const template = (await api('/api/rule-templates', 'POST', { name: '组合测试', groupIds: [group.id, remote.data.group.id] })).data.template;
  const node = (await api('/api/vps/nodes', 'POST', { name: 'Fixture', protocol: 'vless', domain: 'proxy.example', port: 443, tls: false })).data.node;
  const subResult = await api('/api/subscriptions', 'POST', { name: '测试订阅', ruleTemplate: template.id, nodeIds: [node.id] }); assert.equal(subResult.status, 201); const sub = subResult.data.subscription;
  let preview = await api(`/api/subscriptions/${sub.id}/yaml`); assert.equal(preview.status, 200); assert.ok(preview.data.yaml.includes('DOMAIN-SUFFIX,corp.example,DIRECT'));
  assert.equal((await api(`/api/rule-groups/${group.id}`, 'DELETE')).status, 409);
  assert.equal((await api(`/api/rule-templates/${template.id}`, 'DELETE')).status, 409);
  assert.equal((await api(`/api/rule-groups/${group.id}`, 'PATCH', { directDomains: ['new.corp.example'] })).status, 200);
  preview = await api(`/api/subscriptions/${sub.id}/yaml`); assert.ok(preview.data.yaml.includes('DOMAIN-SUFFIX,new.corp.example,DIRECT'));
  assert.equal((await api('/api/settings', 'PATCH', { defaultRuleTemplate: template.id })).status, 200);
  const defaultSub = (await api('/api/subscriptions', 'POST', { name: '默认测试' })).data.subscription; assert.equal(defaultSub.ruleTemplate, template.id);
  assert.equal((await api(`/api/subscriptions/${sub.id}`, 'PATCH', { ruleTemplate: 'missing' })).status, 400);
  assert.equal((await api(`/api/subscriptions/${sub.id}`, 'PATCH', { ruleTemplate: 'standard' })).status, 200);
  assert.equal((await api(`/api/subscriptions/${defaultSub.id}`, 'PATCH', { ruleTemplate: 'standard' })).status, 200);
  await api('/api/settings', 'PATCH', { defaultRuleTemplate: 'standard' });
  assert.equal((await api(`/api/rule-templates/${template.id}`, 'DELETE')).status, 200);
  assert.equal((await api(`/api/rule-groups/${group.id}`, 'DELETE')).status, 200);
});
