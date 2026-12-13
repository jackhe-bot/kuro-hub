import { readJsonBody, sendJson, sendError } from '../http-utils.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';

const PORTAL_PROBE_TTL_MS = 30_000;
const PORTAL_PROBE_TIMEOUT_MS = 2200;
const PORTAL_PROBE_CONCURRENCY = 10;
let portalProbeCache = { checkedAtMs: 0, payload: null };

function probeTcpTarget(host, port, timeoutMs = PORTAL_PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const start = Date.now();
    let done = false;
    const finish = (online) => {
      if (done) return;
      done = true;
      try {
        sock.destroy();
      } catch {
        // ignore
      }
      resolve({ online, latencyMs: online ? Math.max(1, Date.now() - start) : null });
    };
    const sock = net.createConnection({ host, port });
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

function parseProbeHostPort(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (!['http:', 'https:'].includes(u.protocol) || !u.hostname) return null;
    const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host: u.hostname.replace(/^\[|\]$/g, ''), port };
  } catch {
    return null;
  }
}

async function probePortalServices(services, db, config) {
  if (config?.demoMode) {
    const statuses = {};
    for (let i = 0; i < services.length; i++) {
      const svc = services[i];
      statuses[svc.id] = { online: true, latencyMs: 8 + (i % 7) * 5 };
    }
    return { checkedAt: new Date().toISOString(), statuses };
  }

  const gwRoutes = typeof db?.listGatewayRoutes === 'function' ? db.listGatewayRoutes() : [];
  const gwByDomain = new Map();
  for (const rt of gwRoutes) {
    if (rt?.domain && rt?.upstreamUrl) {
      gwByDomain.set(String(rt.domain).toLowerCase(), rt.upstreamUrl);
    }
  }

  const statuses = {};
  let cursor = 0;
  const worker = async () => {
    while (cursor < services.length) {
      const idx = cursor++;
      const svc = services[idx];
      if (!svc?.id || !svc?.href) continue;
      let target = null;
      try {
        const hostLower = new URL(svc.href).hostname.toLowerCase();
        const gwUpstream = gwByDomain.get(hostLower);
        if (gwUpstream) target = parseProbeHostPort(gwUpstream);
      } catch {
        // ignore
      }
      if (!target) target = parseProbeHostPort(svc.href);
      if (!target) {
        statuses[svc.id] = { online: false, latencyMs: null };
        continue;
      }
      const res = await probeTcpTarget(target.host, target.port);
      statuses[svc.id] = { online: res.online, latencyMs: res.latencyMs };
    }
  };
  const workers = Array.from({ length: Math.min(PORTAL_PROBE_CONCURRENCY, Math.max(1, services.length)) }, () =>
    worker()
  );
  await Promise.all(workers);
  return { checkedAt: new Date().toISOString(), statuses };
}

const catalog = JSON.parse(
  fs.readFileSync(new URL('../../public/portal-icons/catalog.json', import.meta.url), 'utf8').replace(/^\uFEFF/, '')
);
const stableId = (value) => crypto.createHash('sha256').update(value).digest('hex').slice(0, 20);

function isValidIconPath(icon) {
  if (!icon) return true;
  if (/^\/portal-icons\/[a-z0-9-]+\.(png|svg|webp)$/i.test(icon)) return true;
  if (icon.startsWith('/i/') && icon.length > 3 && icon.length <= 256) {
    const slugPart = icon.slice(3);
    if (slugPart.includes('/') || slugPart.includes('\\') || slugPart.includes('..') || /[\x00-\x1f\x7f\s]/.test(slugPart)) {
      return false;
    }
    try {
      const decoded = decodeURIComponent(slugPart);
      if (!decoded || decoded.includes('/') || decoded.includes('\\') || decoded.includes('..')) return false;
      return true;
    } catch {
      return false;
    }
  }
  if (icon.startsWith('/icons/') && icon.length > 7 && icon.length <= 512) {
    const relPart = icon.slice(7);
    if (
      !relPart ||
      relPart.includes('\\') ||
      relPart.includes('..') ||
      relPart.includes('//') ||
      /[\x00-\x1f\x7f\s]/.test(relPart)
    ) {
      return false;
    }
    try {
      const decoded = decodeURIComponent(relPart);
      if (
        !decoded ||
        decoded.includes('\\') ||
        decoded.includes('..') ||
        decoded.includes('//') ||
        /[\x00-\x1f\x7f]/.test(decoded)
      ) {
        return false;
      }
      const segments = decoded.split('/');
      if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function portalFromRules(overview) {
  const result = structuredClone(EMPTY_PORTAL);
  for (const p of overview?.pairedDomains || []) {
    if (!p.domain || p.domain.includes('*')) continue;
    const name = String(p.defaultRule?.name || p.homeRule?.name || p.domain).slice(0, 80);
    const groupName = String(p.groupName || '常用服务').trim().slice(0, 40) || '常用服务';
    let group = result.groups.find((g) => g.name === groupName);
    if (!group) {
      if (result.groups.length >= 30) group = result.groups[0];
      else {
        group = { id: 'g-' + stableId(groupName), name: groupName };
        result.groups.push(group);
      }
    }
    const item = {
      id: 's-' + stableId(p.domain),
      name,
      href: `https://${p.domain}`,
      groupId: group.id,
      pinned: true,
      icon: catalog.find((i) => name.toLowerCase().includes(i.name.toLowerCase()))?.icon || '',
    };
    try {
      validatePortal({ ...result, services: [...result.services, item] });
      result.services.push(item);
    } catch {
      /* Unsupported or duplicate rules remain in the original management view. */
    }
    if (result.services.length >= 300) break;
  }
  return result;
}

export const EMPTY_PORTAL = { revision: 0, groups: [{ id: 'default', name: '常用服务' }], services: [] };

export function listPortalIconRefs(db) {
  try {
    const sqlite = db?.db ?? db;
    if (!sqlite || typeof sqlite.prepare !== 'function') return [];
    const tableExists = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='portal_config'")
      .get();
    if (!tableExists) return [];
    const row = sqlite.prepare('SELECT body FROM portal_config WHERE id=1').get();
    if (!row?.body) return [];
    const parsed = JSON.parse(row.body);
    return Array.isArray(parsed?.services) ? parsed.services : [];
  } catch {
    return [];
  }
}

export function rewritePortalIconRefs(db, oldUrls, newUrl) {
  try {
    const sqlite = db?.db ?? db;
    if (!sqlite || typeof sqlite.prepare !== 'function') return 0;
    const tableExists = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='portal_config'")
      .get();
    if (!tableExists) return 0;
    const row = sqlite.prepare('SELECT revision, body FROM portal_config WHERE id=1').get();
    if (!row?.body) return 0;
    const parsed = JSON.parse(row.body);
    if (!Array.isArray(parsed?.services)) return 0;
    const oldSet = new Set(Array.isArray(oldUrls) ? oldUrls : []);
    if (!oldSet.size) return 0;
    let updated = 0;
    for (const svc of parsed.services) {
      if (svc && oldSet.has(svc.icon)) {
        svc.icon = newUrl;
        updated++;
      }
    }
    if (updated > 0) {
      const nextRev = Number(row.revision || 0) + 1;
      parsed.revision = nextRev;
      sqlite
        .prepare('UPDATE portal_config SET revision=?, body=? WHERE id=1')
        .run(nextRev, JSON.stringify(parsed));
    }
    return updated;
  } catch {
    return 0;
  }
}

export function validatePortal(input) {
  if (
    !input ||
    !Number.isInteger(input.revision) ||
    input.revision < 0 ||
    !Array.isArray(input.groups) ||
    !Array.isArray(input.services)
  ) {
    throw new Error('门户配置格式不正确');
  }
  if (!input.groups.length || input.groups.length > 30 || input.services.length > 300) {
    throw new Error('分组应为 1–30 个，服务最多 300 项');
  }
  const ids = new Set();
  const names = new Set();
  const groups = input.groups.map((g) => {
    if (
      !g ||
      typeof g.id !== 'string' ||
      !/^[\w-]{1,80}$/.test(g.id) ||
      ids.has(g.id) ||
      typeof g.name !== 'string' ||
      !g.name.trim() ||
      g.name.length > 40 ||
      names.has(g.name.trim())
    ) {
      throw new Error('分组名称或标识重复、为空或过长');
    }
    ids.add(g.id);
    names.add(g.name.trim());
    return { id: g.id, name: g.name.trim() };
  });
  const serviceIds = new Set();
  const services = input.services.map((s) => {
    if (
      !s ||
      typeof s.id !== 'string' ||
      !/^[\w-]{1,80}$/.test(s.id) ||
      serviceIds.has(s.id) ||
      typeof s.name !== 'string' ||
      !s.name.trim() ||
      s.name.length > 80 ||
      !ids.has(s.groupId)
    ) {
      throw new Error('服务名称、标识或所属分组不正确');
    }
    let url;
    try {
      url = new URL(s.href);
    } catch {
      throw new Error('请输入完整的 http(s) 服务地址');
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || String(s.href).length > 2048) {
      throw new Error('服务地址仅支持不含账号密码的 http(s) 链接');
    }
    const icon = String(s.icon || '');
    if (!isValidIconPath(icon)) {
      throw new Error('请选择内置或 IconHub 图标库中的图标');
    }
    const description = typeof s.description === 'string' ? s.description.trim().slice(0, 120) : '';
    const useBackendProxy = s.useBackendProxy === true;
    const proxyDomain =
      typeof s.proxyDomain === 'string'
        ? s.proxyDomain.trim().toLowerCase().slice(0, 253)
        : '';
    serviceIds.add(s.id);
    return {
      id: s.id,
      name: s.name.trim(),
      href: url.href,
      groupId: s.groupId,
      icon,
      pinned: s.pinned === true,
      ...(description ? { description } : {}),
      ...(useBackendProxy ? { useBackendProxy: true } : {}),
      ...(proxyDomain ? { proxyDomain } : {}),
    };
  });
  return { revision: input.revision, groups, services };
}

export async function handlePortalRoutes({ req, res, pathname, url, config, db, user, openlucky, pluginHost }) {
  if (pathname !== '/api/portal' && pathname !== '/api/portal/status') return false;
  if (!user) return sendError(res, 401, 'Authentication required');
  db.db.exec('CREATE TABLE IF NOT EXISTS portal_config (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, body TEXT NOT NULL)');
  const read = () => {
    const row = db.db.prepare('SELECT revision, body FROM portal_config WHERE id=1').get();
    return row ? { ...JSON.parse(row.body), revision: row.revision } : structuredClone(EMPTY_PORTAL);
  };

  if (pathname === '/api/portal/status') {
    if (req.method !== 'GET') return sendError(res, 405, 'Method not allowed');
    const forceRefresh = url?.searchParams?.get('refresh') === '1';
    const now = Date.now();
    if (!forceRefresh && portalProbeCache.payload && now - portalProbeCache.checkedAtMs < PORTAL_PROBE_TTL_MS) {
      return sendJson(res, 200, portalProbeCache.payload);
    }
    const saved = read();
    const payload = await probePortalServices(Array.isArray(saved.services) ? saved.services : [], db, config);
    portalProbeCache = { checkedAtMs: Date.now(), payload };
    return sendJson(res, 200, payload);
  }
  if (req.method === 'GET') {
    const saved = read();
    if (saved.revision === 0) {
      const reverseProxyProvider = pluginHost?.capabilityBus?.get?.('reverse-proxy') || null;
      const openluckyEnabled =
        pluginHost && typeof pluginHost.isPluginEnabled === 'function'
          ? pluginHost.isPluginEnabled('openlucky')
          : pluginHost?.capabilityBus
            ? Boolean(reverseProxyProvider)
            : Boolean(openlucky);
      const seedSource = openluckyEnabled ? reverseProxyProvider || openlucky : null;
      if (seedSource && typeof seedSource.getOverview === 'function') {
        try {
          const source = await seedSource.getOverview();
          if (!source || source.status === 'error') throw new Error('source unavailable');
          return sendJson(res, 200, portalFromRules(source));
        } catch {
          return sendJson(res, 200, { ...saved, sourceWarning: '暂时无法读取反代服务。可稍后刷新，或手动添加入口。' });
        }
      }
    }
    return sendJson(res, 200, saved);
  }
  if (req.method !== 'PUT') return sendError(res, 405, 'Method not allowed');
  let next;
  try {
    next = validatePortal(await readJsonBody(req));
  } catch (e) {
    return sendError(res, 400, e.message);
  }
  db.db.exec('BEGIN IMMEDIATE');
  try {
    const current = read();
    if (current.revision !== next.revision) {
      db.db.exec('ROLLBACK');
      return sendError(res, 409, '配置已在其他页面更新，请刷新后重试');
    }
    next.revision++;
    db.db
      .prepare('INSERT INTO portal_config(id,revision,body) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,body=excluded.body')
      .run(next.revision, JSON.stringify(next));
    db.db.exec('COMMIT');
  } catch (e) {
    db.db.exec('ROLLBACK');
    throw e;
  }
  return sendJson(res, 200, next);
}
