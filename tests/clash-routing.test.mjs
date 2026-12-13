import test from 'node:test';
import assert from 'node:assert/strict';
import { buildClashYaml } from '../server/clash-builder.mjs';

const node = { id: 'test-node', name: 'Test', enabled: true, protocol: 'vless',
  domain: 'proxy.example.com', port: 443, tls: false, credentialMode: 'node_static',
  staticCredential: '11111111-1111-4111-8111-111111111111' };
const settings = { baseUrl: 'https://homenet.lab.example.com',
  customDirectDomains: ['lab.example.com', 'corp.example.net', '*.corp.example.net', 'bad\n,PROXY'] };
const build = (ruleTemplate = 'standard') => buildClashYaml({ name: 'Test', ruleTemplate }, [node], settings);

test('company and home domains precede third-party blocking and proxy defaults', () => {
  const yaml = build();
  for (const domain of ['lab.example.com', 'corp.example.net']) {
    const rule = `  - DOMAIN-SUFFIX,${domain},DIRECT`;
    assert.equal(yaml.split(rule).length - 1, 1);
    assert.ok(yaml.indexOf(rule) < yaml.indexOf('  - RULE-SET,acl4ssr-reject,REJECT'));
  }
  assert.ok(!yaml.includes('bad\n,PROXY'));
  assert.ok(!yaml.includes('DOMAIN-KEYWORD,qq'));
  assert.ok(yaml.trimEnd().endsWith('- MATCH,PROXY'));
});

test('private IPv4, tailnet, link-local and IPv6 traffic bypass the proxy in both templates', () => {
  for (const template of ['standard', 'minimal']) {
    const yaml = build(template);
    for (const cidr of ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16']) {
      assert.ok(yaml.includes(`IP-CIDR,${cidr},DIRECT,no-resolve`));
    }
    for (const cidr of ['::1/128', 'fc00::/7', 'fe80::/10', 'ff00::/8']) {
      assert.ok(yaml.includes(`IP-CIDR6,${cidr},DIRECT,no-resolve`));
    }
    assert.ok(yaml.includes('DOMAIN-SUFFIX,corp.example.net,DIRECT'));
  }
});

test('split DNS preserves corporate VPN resolution and publicly resolves the subscription origin', () => {
  const yaml = build();
  assert.match(yaml, /"\+\.corp\.example\.net":\n      - "system"/);
  assert.match(yaml, /"\+\.lab\.example\.com":\n      - "system"/);
  assert.match(yaml, /"homenet\.lab\.example\.com":\n      - "https:\/\/dns\.alidns\.com\/dns-query"/);
  assert.match(yaml, /"\+\.google\.com":\n      - "https:\/\/1\.1\.1\.1\/dns-query#PROXY"/);
  assert.ok(yaml.includes('    - "+.corp.example.net"'));
  assert.ok(yaml.includes('  proxy-server-nameserver:'));
  assert.ok(!yaml.includes('dhcp://WLAN'));
});

test('plain-text provider feeds declare their format and minimal subscriptions omit providers', () => {
  assert.equal((build().match(/    format: text/g) || []).length, 2);
  assert.ok(!build('minimal').includes('rule-providers:'));
});
