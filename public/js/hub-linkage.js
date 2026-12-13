/**
 * HomeNet Hub — Shared Cross-Module Linkage Helpers
 * Powers Web Proxy (#/openlucky) <-> Homepage (#/homepage, #/home) <-> IconHub (#/iconhub)
 * and Cross-Subdomain Auth Return (?next=https://*.lab.example.com/...).
 */

import { apiGet, apiPut } from './api.js';
import { safeUrl } from './components.js';

export const OPENLUCKY_PREFILL_KEY = 'homenet:openlucky-prefill';
export const HOMEPAGE_FOCUS_KEY = 'homenet:homepage-focus';

const SUBDOMAIN_ICON_ALIASES = {
  auth: ['authentik'],
  bitwarden: ['vaultwarden', 'bitwarden'],
  code: ['vscode', 'code-server'],
  fn: ['fnos'],
  git: ['folder-gitea', 'gitea'],
  kuro: ['kuro-hub', 'homenet-hub'],
  homenet: ['kuro-hub', 'homenet-hub'],
  istore: ['istoreos'],
  lucky: ['lucky', 'openlucky'],
  monitor: ['vps-monitor'],
  pt: ['pt-accelerator', 'cloudflare'],
  qb: ['qbittorrent'],
  router: ['asus', 'asus-路由器'],
  adguard: ['adguardhome', 'adguard'],
};

/* ============================================================================
 * Domain & URL Helpers
 * ============================================================================ */
export function normalizeDomainHost(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`;
    const u = new URL(withScheme);
    return u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  } catch {
    return s
      .replace(/^https?:\/\//i, '')
      .split(/[/:?#]/)[0]
      .replace(/\.$/, '')
      .toLowerCase();
  }
}

export function isIpHostname(host) {
  const h = String(host || '').trim().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) {
    return h.split('.').every((oct) => Number(oct) >= 0 && Number(oct) <= 255);
  }
  if (h.includes(':')) return /^[0-9a-f:]+$/i.test(h);
  return false;
}

export function isPrivateLanIpUrl(rawUrl) {
  const safe = safeUrl(rawUrl);
  if (!safe) return false;
  let host = '';
  try {
    host = new URL(safe).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return false;
  }
  if (!host) return false;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return false;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  return false;
}

export function sanitizeGatewayUpstream(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (!u.hostname || u.username || u.password) return '';
    return u.href;
  } catch {
    return '';
  }
}

export function isHostnameInDomain(hostname, domainOrCookie) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  const root = String(domainOrCookie || '').trim().toLowerCase().replace(/^\.+/, '').replace(/\.$/, '');
  if (!host || !root || !root.includes('.')) return false;
  return host === root || host.endsWith(`.${root}`);
}

export function deriveRootDomain(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!h || h === 'localhost' || isIpHostname(h)) return '';
  const parts = h.split('.').filter(Boolean);
  if (parts.length < 2) return '';
  return parts.slice(-2).join('.');
}

/* ============================================================================
 * Cross-Subdomain Auth ?next= Helpers
 * ============================================================================ */
export function extractNextParam() {
  try {
    const searchNext = new URLSearchParams(window.location.search || '').get('next');
    if (searchNext && searchNext.trim()) return searchNext.trim();
  } catch {
    // ignore
  }
  try {
    const hash = String(window.location.hash || '');
    const qIdx = hash.indexOf('?');
    if (qIdx !== -1) {
      const hashNext = new URLSearchParams(hash.slice(qIdx + 1)).get('next');
      if (hashNext && hashNext.trim()) return hashNext.trim();
    }
  } catch {
    // ignore
  }
  return '';
}

export function parseNextTarget(rawNext, { cookieDomain = '', currentHost = '', baseUrl = '' } = {}) {
  const trimmed = String(rawNext || '').trim();
  if (!trimmed || /[\x00-\x1f\x7f\\]/.test(trimmed)) return null;

  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || /^\/[\\/]|^\/%2f|^\/%5c/i.test(trimmed)) return null;
    return {
      raw: trimmed,
      url: trimmed,
      host: '',
      isHttpsExternal: false,
      sameRootValid: true,
    };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
    return null;
  }

  const targetHost = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const curHost = String(currentHost || window.location.hostname || '').toLowerCase().replace(/\.$/, '');
  const baseHost = normalizeDomainHost(baseUrl);

  const candidateRoots = [];
  if (cookieDomain) candidateRoots.push(cookieDomain);
  const r1 = deriveRootDomain(curHost);
  if (r1) candidateRoots.push(r1);
  const r2 = deriveRootDomain(baseHost);
  if (r2) candidateRoots.push(r2);

  const sameOrigin = parsed.origin === window.location.origin;
  const sameRootValid =
    sameOrigin || candidateRoots.some((root) => isHostnameInDomain(targetHost, root));

  return {
    raw: trimmed,
    url: parsed.href,
    host: targetHost,
    isHttpsExternal: !sameOrigin,
    sameRootValid,
  };
}

/* ============================================================================
 * IconHub Fuzzy Matching & Broken-Ref Detection
 * ============================================================================ */
export function extractIconSlugFromUrl(iconUrl) {
  const raw = String(iconUrl || '').trim();
  if (!raw) return '';
  let path = raw;
  try {
    if (/^https?:\/\//i.test(raw)) {
      path = new URL(raw).pathname;
    }
  } catch {
    path = raw;
  }
  const m = path.match(/^\/i\/([^/?#]+)/i);
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]).trim().toLowerCase();
  } catch {
    return m[1].trim().toLowerCase();
  }
}

export function isBrokenIconRef(iconUrl, icons = []) {
  const raw = String(iconUrl || '').trim();
  if (!raw) return false;
  const slug = extractIconSlugFromUrl(raw);
  if (!slug) return false;
  const list = Array.isArray(icons) ? icons : [];
  if (!list.length) return false;
  return !list.some((ic) => {
    const icSlug = String(ic?.slug || '').trim().toLowerCase();
    const icUrl = String(ic?.url || '').trim();
    const legUrl = String(ic?.legacyUrl || '').trim();
    return icSlug === slug || icUrl === raw || (legUrl && legUrl === raw);
  });
}

export function findBestIconMatch(icons = [], { name = '', domain = '' } = {}) {
  if (!Array.isArray(icons) || !icons.length) return null;
  const bySlug = new Map();
  const byName = new Map();
  for (const ic of icons) {
    const s = String(ic?.slug || '').trim().toLowerCase();
    const n = String(ic?.name || '').trim().toLowerCase();
    if (s && !bySlug.has(s)) bySlug.set(s, ic);
    if (n && !byName.has(n)) byName.set(n, ic);
  }

  const host = normalizeDomainHost(domain);
  const candidates = [];
  if (host) {
    const parts = host.split('.').filter(Boolean);
    const sub = parts[0] || '';
    if (sub) {
      candidates.push(sub);
      if (SUBDOMAIN_ICON_ALIASES[sub]) candidates.push(...SUBDOMAIN_ICON_ALIASES[sub]);
    }
    if (parts.length >= 3 && parts[1]) {
      candidates.push(parts[1]);
    }
  }

  const cleanTitle = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/^(?:cn|home|内网|外网)\s*[/\-·]\s*/i, '')
    .trim();
  if (cleanTitle) {
    candidates.push(cleanTitle);
    const firstWord = cleanTitle.split(/[\s/·-]+/)[0];
    if (firstWord) {
      candidates.push(firstWord);
      if (SUBDOMAIN_ICON_ALIASES[firstWord]) candidates.push(...SUBDOMAIN_ICON_ALIASES[firstWord]);
    }
  }

  for (const key of candidates) {
    if (!key) continue;
    if (bySlug.has(key)) return bySlug.get(key);
    if (byName.has(key)) return byName.get(key);
  }

  // Soft substring fallback for partial matches (>= 3 chars)
  const tokens = candidates.filter((k) => k && k.length >= 3);
  for (const tok of tokens) {
    const found = icons.find((ic) => {
      const s = String(ic?.slug || '').toLowerCase();
      const n = String(ic?.name || '').toLowerCase();
      return (s && (s.includes(tok) || tok.includes(s))) || (n && (n.includes(tok) || tok.includes(n)));
    });
    if (found) return found;
  }

  return null;
}

/* ============================================================================
 * Cross-Module Mutation Sync Helpers
 * ============================================================================ */
export function genPortalId(prefix = 'svc') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export async function syncGatewayRouteFields(domain, patch = {}, existingRoute = null) {
  const host = normalizeDomainHost(domain);
  if (!host || isIpHostname(host)) return null;

  let base = existingRoute;
  if (!base) {
    try {
      const gwRes = await apiGet('/api/gateway/routes');
      const list = Array.isArray(gwRes?.routes) ? gwRes.routes : [];
      base = list.find((r) => normalizeDomainHost(r.domain) === host) || null;
    } catch {
      base = null;
    }
  }

  const authMode = patch.authMode || base?.authMode || 'direct';
  const rawUpstream =
    patch.upstreamUrl !== undefined ? patch.upstreamUrl : (base?.upstreamUrl || '');
  const upstreamUrl = sanitizeGatewayUpstream(rawUpstream);

  // If route doesn't exist and caller only wants to sync when it already exists
  if (!base && patch.onlyIfExists) {
    return null;
  }

  // Server requires valid upstreamUrl when authMode === 'gateway'
  if (authMode === 'gateway' && !upstreamUrl) {
    return null;
  }

  const body = {
    serviceName: patch.serviceName !== undefined ? patch.serviceName : (base?.serviceName || ''),
    upstreamUrl,
    authMode,
    tlsInsecure: patch.tlsInsecure !== undefined ? Boolean(patch.tlsInsecure) : Boolean(base?.tlsInsecure),
    useLanAutologin:
      patch.useLanAutologin !== undefined ? Boolean(patch.useLanAutologin) : Boolean(base?.useLanAutologin),
    icon: patch.icon !== undefined ? String(patch.icon || '') : String(base?.icon || ''),
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : (base ? Boolean(base.enabled) : true),
  };

  return apiPut(`/api/gateway/routes/${encodeURIComponent(host)}`, body);
}

export async function syncPortalIconForDomain(domain, nextIconUrl, { serviceId = null } = {}) {
  const host = normalizeDomainHost(domain);
  if (!host && !serviceId) return { updated: false, count: 0 };

  const portal = await apiGet('/api/portal');
  const services = Array.isArray(portal?.services) ? portal.services : [];
  let changed = 0;

  const nextServices = services.map((s) => {
    const matchById = serviceId && s.id === serviceId;
    const matchByHost = host && normalizeDomainHost(s.href) === host;
    if (matchById || matchByHost) {
      if ((s.icon || '') !== (nextIconUrl || '')) {
        changed += 1;
        return { ...s, icon: nextIconUrl || '' };
      }
    }
    return s;
  });

  if (!changed) return { updated: false, count: 0, portal };

  const saved = await apiPut('/api/portal', {
    revision: portal.revision,
    groups: portal.groups,
    services: nextServices,
  });
  return { updated: true, count: changed, portal: saved };
}

export async function upsertPortalCardForDomain({
  portalServiceId = '',
  domain,
  name,
  path = '/',
  groupId = '',
  icon = '',
  pinned = true,
  description = '',
}) {
  const host = normalizeDomainHost(domain);
  if (!host) throw new Error('无效的域名');

  const cleanPath = String(path || '/').trim();
  const normalizedPath = cleanPath ? (cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`) : '/';
  const href = `https://${host}${normalizedPath}`;

  const portal = await apiGet('/api/portal');
  const groups = Array.isArray(portal?.groups) && portal.groups.length
    ? portal.groups
    : [{ id: 'default', name: '常用服务' }];
  const services = Array.isArray(portal?.services) ? portal.services : [];

  const targetGroupId = groups.some((g) => g.id === groupId) ? groupId : groups[0].id;

  let existingIdx = -1;
  if (portalServiceId) {
    existingIdx = services.findIndex((s) => s.id === portalServiceId);
  }
  if (existingIdx < 0) {
    existingIdx = services.findIndex((s) => normalizeDomainHost(s.href) === host);
  }

  const nextServices = [...services];
  const cleanName = String(name || host).trim().slice(0, 80);
  const cleanDesc = String(description || '').trim().slice(0, 120);
  const cleanIcon = safeUrl(icon, { allowRelative: true });

  let mode = 'created';
  if (existingIdx >= 0) {
    mode = 'updated';
    const prev = nextServices[existingIdx];
    nextServices[existingIdx] = {
      ...prev,
      name: cleanName,
      href,
      groupId: targetGroupId,
      icon: cleanIcon,
      pinned: Boolean(pinned),
      ...(cleanDesc ? { description: cleanDesc } : {}),
    };
    if (!cleanDesc) delete nextServices[existingIdx].description;
  } else {
    nextServices.push({
      id: genPortalId('svc'),
      name: cleanName,
      href,
      groupId: targetGroupId,
      icon: cleanIcon,
      pinned: Boolean(pinned),
      ...(cleanDesc ? { description: cleanDesc } : {}),
    });
  }

  const saved = await apiPut('/api/portal', {
    revision: portal.revision,
    groups,
    services: nextServices,
  });
  return { mode, portal: saved };
}

export async function removePortalCardsByDomain(domain) {
  const host = normalizeDomainHost(domain);
  if (!host) return { removed: 0 };

  const portal = await apiGet('/api/portal');
  const services = Array.isArray(portal?.services) ? portal.services : [];
  const remaining = services.filter((s) => normalizeDomainHost(s.href) !== host);
  const removed = services.length - remaining.length;
  if (!removed) return { removed: 0, portal };

  const saved = await apiPut('/api/portal', {
    revision: portal.revision,
    groups: portal.groups,
    services: remaining,
  });
  return { removed, portal: saved };
}
