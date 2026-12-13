import { isIP } from 'node:net';
import { resolve4, resolve6 } from 'node:dns/promises';
import { createHash } from 'node:crypto';

const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
export const DEFAULT_DOMAIN_DNS = ['1.1.1.1', '1.0.0.1'];
export const isExit = (cidr) => cidr === '0.0.0.0/0' || cidr === '::/0';

function ipNumber(ip) {
  const family = isIP(ip);
  if (family === 4) return { family, bits: 32, value: ip.split('.').reduce((n, p) => (n << 8n) | BigInt(p), 0n) };
  if (family !== 6 || ip.includes('%')) throw fail('请输入有效的 IPv4 或 IPv6 地址');
  let expanded = ip;
  if (ip.includes('.')) {
    const last = ip.lastIndexOf(':');
    const v4 = ipNumber(ip.slice(last + 1)).value;
    expanded = `${ip.slice(0, last)}:${(v4 >> 16n).toString(16)}:${(v4 & 65535n).toString(16)}`;
  }
  const halves = expanded.split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const parts = halves.length === 2 ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return { family, bits: 128, value: parts.reduce((n, p) => (n << 16n) | BigInt(`0x${p}`), 0n) };
}

export function normalizeCidr(input) {
  if (typeof input !== 'string' || input.length > 64) throw fail('网段需填写 CIDR，例如 10.0.0.0/8');
  const [ip, prefix, extra] = input.trim().split('/');
  if (extra !== undefined || !/^\d{1,3}$/.test(prefix || '')) throw fail('网段需填写 CIDR，例如 10.0.0.0/8');
  const parsed = ipNumber(ip);
  const length = Number(prefix);
  if (length > parsed.bits) throw fail('网段掩码超出地址范围');
  const shift = BigInt(parsed.bits - length);
  const value = (parsed.value >> shift) << shift;
  const address = parsed.family === 4
    ? [24n, 16n, 8n, 0n].map((s) => String((value >> s) & 255n)).join('.')
    : new URL(`http://[${Array.from({ length: 8 }, (_, i) => ((value >> BigInt((7 - i) * 16)) & 65535n).toString(16)).join(':')}]/`).hostname.slice(1, -1);
  return `${address}/${length}`;
}

export function containsIp(cidr, ip) {
  try {
    const [address, length] = normalizeCidr(cidr).split('/');
    const a = ipNumber(address), b = ipNumber(ip);
    const shift = BigInt(a.bits - Number(length));
    return a.family === b.family && (a.value >> shift) === (b.value >> shift);
  } catch { return false; }
}

export function normalizeRules(input) {
  if (!Array.isArray(input) || input.length > 64) throw fail('最多配置 64 条子网规则');
  const seen = new Set();
  return input.map((row) => {
    const cidr = normalizeCidr(row?.cidr);
    if (isExit(cidr)) throw fail('默认出口请在高级路由审批中单独配置');
    if (seen.has(cidr)) throw fail(`重复网段：${cidr}`);
    seen.add(cidr);
    if (typeof row.enabled !== 'boolean') throw fail('请选择是否批准此网段');
    const label = String(row.label || '').trim();
    if (label.length > 60 || /[\x00-\x1f]/.test(label)) throw fail('规则名称最多 60 个字符，不能包含控制字符');
    if (!Array.isArray(row.domains) || row.domains.length > 12) throw fail('每条规则最多关联 12 个域名');
    const domains = [...new Set(row.domains.map((raw) => {
      const domain = String(raw).trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
      if (domain.length > 253 || !domain.includes('.') || isIP(domain) || !domain.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) throw fail('域名请填写完整名称，例如 corp.example.net，不含协议或路径');
      return domain;
    }))];
    const rawServers = row.nameservers === undefined ? DEFAULT_DOMAIN_DNS : row.nameservers;
    if (!Array.isArray(rawServers) || rawServers.length > 4 || (domains.length && !rawServers.length)) throw fail('域名规则需配置 1 到 4 个 DNS 服务器 IP');
    const nameservers = [...new Set(rawServers.map((raw) => {
      const ip = String(raw).trim();
      if (!isIP(ip) || ip.includes('%') || ['0.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16', '224.0.0.0/3', '::/128', '::1/128', 'fe80::/10', 'ff00::/8'].some((range) => containsIp(range, ip))) throw fail('DNS 服务器请填写有效的单播 IPv4 / IPv6 地址');
      return normalizeCidr(`${ip}/${isIP(ip) === 4 ? 32 : 128}`).split('/')[0];
    }))];
    if (domains.length && !['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'].some((privateCidr) => Number(cidr.split('/')[1]) >= Number(privateCidr.split('/')[1]) && containsIp(privateCidr, cidr.split('/')[0]))) throw fail('域名内外网分流规则需关联私有网段，公网地址保持原有网络');
    return { cidr, label, domains, nameservers, enabled: row.enabled };
  });
}

export function buildRuleState(node, stored = { rules: [], version: 0 }) {
  const available = new Set((node.availableRoutes || []).map(normalizeCidr));
  const approved = new Set((node.approvedRoutes || []).map(normalizeCidr));
  const metadata = new Map(stored.rules.map((r) => [r.cidr, r]));
  const cidrs = [...new Set([...metadata.keys(), ...available, ...approved])].filter((r) => !isExit(r));
  const rules = cidrs.map((cidr) => {
    const row = metadata.get(cidr);
    const enabled = approved.has(cidr);
    return { cidr, label: row?.label || '', domains: row?.domains || [], nameservers: row?.nameservers || DEFAULT_DOMAIN_DNS, enabled,
      advertised: available.has(cidr), online: node.online,
      status: !available.has(cidr) ? 'unadvertised' : !enabled ? 'unapproved' : !node.online ? 'offline' : 'distributed' };
  });
  const revision = createHash('sha256').update(JSON.stringify({ version: stored.version, available: [...available].sort(), approved: [...approved].sort() })).digest('hex');
  return { nodeId: node.id, nodeName: node.givenName || node.name, rules, revision,
    advertisedRoutes: [...available].filter((r) => !isExit(r)),
    exitRoutes: [...approved].filter(isExit) };
}

export function compileDomainPolicies(nodes, records, replacement) {
  const byId = new Map(records.map((item) => [item.nodeId, item.rules]));
  if (replacement) byId.set(replacement.nodeId, replacement.rules);
  const policies = {};
  for (const node of nodes) {
    const approved = new Set(node.approvedRoutes || []);
    for (const rule of byId.get(node.id) || []) {
      if (!approved.has(rule.cidr)) continue;
      const [normalized] = normalizeRules([{ ...rule, enabled: true }]);
      for (const domain of normalized.domains) {
        if (policies[domain] && JSON.stringify(policies[domain]) !== JSON.stringify(normalized.nameservers)) throw fail(`域名 ${domain} 的 DNS 服务器配置冲突`);
        policies[domain] = normalized.nameservers;
      }
    }
  }
  if (Object.keys(policies).length > 128) throw fail('最多应用 128 个域名');
  return Object.fromEntries(Object.entries(policies).sort(([a], [b]) => a.localeCompare(b)));
}

export function matchingDomain(target, policies = {}) {
  const value = String(target).toLowerCase().replace(/\.$/, '');
  return Object.keys(policies).filter((domain) => value === domain || value.endsWith(`.${domain}`)).sort((a, b) => b.length - a.length)[0] || null;
}

// Read only prediction from control-plane state; never presented as a client connectivity test.
export function predictAddress(ip, nodes) {
  const peer = nodes.find((node) => [node.ipv4, node.ipv6, ...(node.ipAddresses || [])].some((address) => {
    try { const a = ipNumber(address), b = ipNumber(ip); return a.family === b.family && a.value === b.value; } catch { return false; }
  }));
  if (peer) return { ip, kind: 'peer', matches: [{ nodeId: peer.id, nodeName: peer.givenName || peer.name, cidr: ip, online: peer.online }], pending: [] };
  const candidates = nodes.flatMap((node) => (node.approvedRoutes || []).filter((cidr) => !isExit(cidr) && containsIp(cidr, ip)).map((cidr) => ({
    nodeId: node.id, nodeName: node.givenName || node.name, cidr,
    advertised: (node.availableRoutes || []).includes(cidr), online: node.online,
  })));
  const published = candidates.filter((r) => r.advertised);
  const longest = Math.max(-1, ...published.map((r) => Number(r.cidr.split('/')[1])));
  const matches = published.filter((r) => Number(r.cidr.split('/')[1]) === longest);
  return { ip, kind: matches.length ? 'mesh' : 'default', matches, pending: candidates.filter((r) => !r.advertised) };
}

export async function previewTarget(input, nodes, resolver = { resolve4, resolve6 }) {
  const target = String(input || '').trim();
  if (isIP(target) && !target.includes('%')) return { target, source: 'ip', answers: [predictAddress(target, nodes)] };
  const domain = normalizeRules([{ cidr: '10.0.0.0/8', enabled: false, domains: [target] }])[0].domains[0];
  let timer;
  const results = await Promise.race([
    Promise.allSettled([resolver.resolve4(domain), resolver.resolve6(domain)]),
    new Promise((_, reject) => { timer = setTimeout(() => reject(fail('DNS 查询超时，请稍后重试或输入 IP', 504)), 5000); }),
  ]).finally(() => clearTimeout(timer));
  const ips = [...new Set(results.flatMap((r) => r.status === 'fulfilled' ? r.value : []))];
  if (!ips.length) throw fail('所用 DNS 未返回此域名的 IP；请检查域名与 DNS 服务器，或输入已知 IP 预览', 422);
  return { target: domain, source: 'server-dns', answers: ips.map((ip) => predictAddress(ip, nodes)) };
}
