import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import {
  readJsonBody,
  safeDecodeURIComponent,
  SECURITY_HEADERS,
  sendError,
  sendJson,
} from '../http-utils.mjs';
import {
  listPortalIconRefs as fallbackListPortalIconRefs,
  rewritePortalIconRefs as fallbackRewritePortalIconRefs,
} from './portal.mjs';

const MAX_ICON_BYTES = 1536 * 1024; // 1.5 MiB raw icon payload
const MAX_UPLOAD_JSON_BYTES = 2560 * 1024; // ~2.5 MiB base64 JSON envelope
const SAFE_SLUG_RE = /^[\p{L}\p{N}_][\p{L}\p{N}._-]{0,63}$/u;
const SVG_SANDBOX_CSP =
  "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";
const ICONHUB_EMBED_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://raw.githubusercontent.com https://cdn.jsdelivr.net; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'";
const PUBLIC_PROXY_TIMEOUT_MS = 15 * 1000;
const EMBED_PROXY_TIMEOUT_MS = 5 * 60 * 1000;

const MIME_TO_EXT = {
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/x-icon': 'ico',
};

const EXT_TO_MIME = {
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
};

export const BUILTIN_ICONS = [
  { slug: 'emby', name: 'Emby', category: '常用应用', file: 'icon-01.png' },
  { slug: 'fnos', name: '飞牛 NAS', category: '常用应用', file: 'icon-02.png' },
  { slug: '飞牛影视', name: '飞牛影视', category: '常用应用', file: 'icon-32.png' },
  { slug: '飞牛相册', name: '飞牛相册', category: '常用应用', file: 'icon-03.png' },
  { slug: '飞牛音乐', name: '飞牛音乐', category: '常用应用', file: 'icon-04.png' },
  { slug: 'blinko', name: 'Blinko', category: '常用应用', file: 'icon-05.png' },
  { slug: 'vaultwarden', name: 'Vaultwarden', category: '常用应用', file: 'icon-06.png' },
  { slug: 'openlist', name: 'OpenList', category: '常用应用', file: 'icon-07.svg' },
  { slug: 'moviepilot', name: 'MoviePilot', category: '常用应用', file: 'icon-08.png' },
  { slug: 'gitlab', name: 'GitLab', category: '常用应用', file: 'icon-09.svg' },
  { slug: 'folder-gitea', name: 'Gitea', category: '常用应用', file: 'icon-10.png' },
  { slug: 'model-gateway', name: '模型网关', category: '创作与工具', file: 'icon-11.svg' },
  { slug: 'halo', name: 'Halo', category: '创作与工具', file: 'icon-12.png' },
  { slug: 'hermes-agent', name: 'Hermes Agent', category: '创作与工具', file: 'icon-13.svg' },
  { slug: 'iconhub', name: 'IconHub', category: '创作与工具', file: 'icon-14.svg' },
  { slug: 'speedtest', name: 'SpeedTest', category: '创作与工具', file: 'icon-15.png' },
  { slug: 'code-server', name: 'code-server', category: '创作与工具', file: 'icon-16.svg' },
  { slug: 'kuro-hub', name: 'Kuro Hub', category: '设备管理', file: 'icon-17.svg' },
  { slug: 'homenet-hub', name: 'Kuro Hub (兼容)', category: '设备管理', file: 'icon-17.svg' },
  { slug: 'private-mesh', name: '私有组网', category: '设备管理', file: 'icon-18.svg' },
  { slug: 'pve', name: 'PVE', category: '设备管理', file: 'icon-19.png' },
  { slug: 'lucky', name: 'OpenLucky', category: '设备管理', file: 'icon-20.png' },
  { slug: 'waf', name: '网站防护', category: '设备管理', file: 'icon-21.svg' },
  { slug: 'istoreos', name: 'iStoreOS', category: '设备管理', file: 'icon-22.png' },
  { slug: 'asus', name: 'ASUS 路由器', category: '设备管理', file: 'icon-23.svg' },
  { slug: 'authentik', name: 'Authentik', category: '设备管理', file: 'icon-24.svg' },
  { slug: 'adguard', name: 'AdGuard Home', category: '设备管理', file: 'icon-25.png' },
  { slug: 'vps-monitor', name: 'VPS 监控', category: '设备管理', file: 'icon-26.svg' },
  { slug: 'duplicati', name: 'Duplicati', category: '存储与下载', file: 'icon-27.svg' },
  { slug: 'qbittorrent', name: 'qBittorrent', category: '存储与下载', file: 'icon-28.png' },
  { slug: 'pt-accelerator', name: 'PT-Accelerator', category: '存储与下载', file: 'icon-29.png' },
  { slug: 'minio', name: 'MinIO', category: '存储与下载', file: 'icon-30.svg' },
  { slug: 'zerotier', name: 'Zerotier', category: '存储与下载', file: 'icon-31.png' },
];

const BUILTIN_BY_SLUG = new Map(BUILTIN_ICONS.map((item) => [item.slug.toLowerCase(), item]));

function ensureSchema(db) {
  db.db.exec(`
    CREATE TABLE IF NOT EXISTS iconhub_icons (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_name TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      is_override INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
}

function getIconsDir(config) {
  const dir = path.join(config.dataDir, 'iconhub-icons');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function normalizeSlug(raw) {
  const s = String(raw || '').trim();
  if (!s || s.includes('..') || s.includes('/') || s.includes('\\') || !SAFE_SLUG_RE.test(s)) {
    throw new Error('图标标识仅支持中英文、数字、下划线、点与连字符（1–64 字符）');
  }
  return s;
}

export function iconUrlForSlug(slug) {
  return `/i/${encodeURIComponent(slug)}`;
}

export function sanitizeSvg(rawText) {
  let svg = String(rawText || '').trim();
  if (!/<svg[\s>]/i.test(svg)) {
    throw new Error('无效的 SVG 图标内容');
  }
  // Remove active/scriptable elements and inline event handlers
  svg = svg
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!ENTITY[\s\S]*?>/gi, '')
    .replace(/<(script|foreignObject|iframe|object|embed|applet|meta|link)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|foreignObject|iframe|object|embed|applet|meta|link)\b[^>]*\/?>/gi, '')
    .replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:xlink:)?href\s*=\s*(["'])\s*(?:javascript|vbscript|data:text\/html)[\s\S]*?\1/gi, '');
  if (!/<svg[\s>]/i.test(svg)) {
    throw new Error('SVG 净化后缺少根节点');
  }
  return Buffer.from(svg, 'utf8');
}

export function detectAndValidateImage(buf, declaredMime = '') {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new Error('图标文件内容为空');
  }
  if (buf.length > MAX_ICON_BYTES) {
    throw new Error('图标文件超过 1.5 MB 上限');
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { buffer: buf, mimeType: 'image/png', ext: 'png' };
  }
  // JPEG: FF D8 FF
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { buffer: buf, mimeType: 'image/jpeg', ext: 'jpg' };
  }
  // GIF: GIF87a / GIF89a
  if (buf.length >= 6 && buf.subarray(0, 4).toString('ascii') === 'GIF8') {
    return { buffer: buf, mimeType: 'image/gif', ext: 'gif' };
  }
  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { buffer: buf, mimeType: 'image/webp', ext: 'webp' };
  }
  // ICO: 00 00 01 00 or 00 00 02 00
  if (buf.length >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && (buf[2] === 0x01 || buf[2] === 0x02) && buf[3] === 0x00) {
    return { buffer: buf, mimeType: 'image/x-icon', ext: 'ico' };
  }
  // SVG text detection
  const head = buf.subarray(0, 512).toString('utf8').trimStart();
  if (
    head.startsWith('<svg') ||
    (head.startsWith('<?xml') && buf.toString('utf8').includes('<svg')) ||
    declaredMime === 'image/svg+xml'
  ) {
    const clean = sanitizeSvg(buf.toString('utf8'));
    if (clean.length > MAX_ICON_BYTES) {
      throw new Error('SVG 文件超过 1.5 MB 上限');
    }
    return { buffer: clean, mimeType: 'image/svg+xml', ext: 'svg' };
  }

  throw new Error('仅支持 PNG、SVG、WebP、JPEG、GIF 或 ICO 图标文件');
}

function isPrivateIpAddress(ip) {
  const norm = String(ip || '').toLowerCase().replace(/^::ffff:/, '');
  if (net.isIPv4(norm)) {
    const parts = norm.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(norm)) {
    if (norm === '::1' || norm === '::') return true;
    if (norm.startsWith('fc') || norm.startsWith('fd') || norm.startsWith('fe80')) return true;
    return false;
  }
  return true;
}

async function fetchRemoteIcon(sourceUrl) {
  let u;
  try {
    u = new URL(String(sourceUrl || '').trim());
  } catch {
    throw new Error('请输入有效的 http(s) 图标地址');
  }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) {
    throw new Error('远程图标仅支持不含账号密码的 http(s) 地址');
  }
  if (net.isIP(u.hostname)) {
    if (isPrivateIpAddress(u.hostname)) {
      throw new Error('禁止从内网或回环地址拉取远程图标');
    }
  } else {
    let addrs = [];
    try {
      addrs = await dns.lookup(u.hostname, { all: true });
    } catch {
      throw new Error('远程图标域名解析失败');
    }
    if (!addrs.length || addrs.some((a) => isPrivateIpAddress(a.address))) {
      throw new Error('禁止从解析至内网/回环地址的域名拉取远程图标');
    }
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 8000);
  try {
    const resp = await fetch(u.href, {
      method: 'GET',
      redirect: 'follow',
      signal: ac.signal,
      headers: { 'User-Agent': 'HomeNet-Hub-IconHub/1.0' },
    });
    if (!resp.ok) {
      throw new Error(`远程图标拉取失败（HTTP ${resp.status}）`);
    }
    const finalHost = new URL(resp.url).hostname;
    if (finalHost !== u.hostname) {
      if (net.isIP(finalHost)) {
        if (isPrivateIpAddress(finalHost)) throw new Error('重定向目标为受限内网地址');
      } else {
        const finalAddrs = await dns.lookup(finalHost, { all: true }).catch(() => []);
        if (!finalAddrs.length || finalAddrs.some((a) => isPrivateIpAddress(a.address))) {
          throw new Error('重定向目标解析为受限内网地址');
        }
      }
    }
    const contentLength = Number(resp.headers.get('content-length') || 0);
    if (contentLength > MAX_ICON_BYTES) {
      throw new Error('远程图标超过 1.5 MB 上限');
    }
    const arrBuf = await resp.arrayBuffer();
    const buf = Buffer.from(arrBuf);
    const mime = String(resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    return detectAndValidateImage(buf, mime);
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('拉取远程图标超时（8 秒）');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function decodeBase64Payload(dataBase64, mimeType = '') {
  let raw = String(dataBase64 || '').trim();
  let inferredMime = String(mimeType || '').trim().toLowerCase();
  const dataUriMatch = raw.match(/^data:([^;]+);base64,(.+)$/i);
  if (dataUriMatch) {
    inferredMime = inferredMime || dataUriMatch[1].toLowerCase();
    raw = dataUriMatch[2];
  }
  const buf = Buffer.from(raw, 'base64');
  return detectAndValidateImage(buf, inferredMime);
}

function resolvePortalRefProvider(db, pluginHost) {
  if (pluginHost) {
    if (typeof pluginHost.isPluginEnabled === 'function' && !pluginHost.isPluginEnabled('portal')) {
      return null;
    }
    const provider = pluginHost.capabilityBus?.get?.('portal-icon-refs') || null;
    if (provider && typeof provider === 'object') {
      return provider;
    }
    return null;
  }
  // Safe fallback ONLY when pluginHost is not passed (e.g. isolated legacy unit tests)
  return {
    listServices: () => fallbackListPortalIconRefs(db),
    rewriteIconRefs: (oldUrls, newUrl) => fallbackRewritePortalIconRefs(db, oldUrls, newUrl),
  };
}

function readPortalServicesViaProvider(portalRefProvider) {
  if (!portalRefProvider || typeof portalRefProvider.listServices !== 'function') return [];
  try {
    const services = portalRefProvider.listServices();
    return Array.isArray(services) ? services : [];
  } catch {
    return [];
  }
}

function rewritePortalIconRefsViaProvider(portalRefProvider, oldUrls, newUrl) {
  if (!portalRefProvider || typeof portalRefProvider.rewriteIconRefs !== 'function') return 0;
  try {
    const count = Number(portalRefProvider.rewriteIconRefs(oldUrls, newUrl) || 0);
    return Number.isFinite(count) ? count : 0;
  } catch {
    return 0;
  }
}

function listAllIcons(db, config, portalRefProvider = null) {
  ensureSchema(db);
  const customRows = db.db.prepare('SELECT * FROM iconhub_icons ORDER BY updated_at DESC').all();
  const customByLower = new Map(customRows.map((r) => [r.slug.toLowerCase(), r]));
  const portalServices = readPortalServicesViaProvider(portalRefProvider);

  const refsFor = (slug, builtinFile = '') => {
    const encodedUrl = iconUrlForSlug(slug);
    const rawUrl = `/i/${slug}`;
    const legacyUrl = builtinFile ? `/portal-icons/${builtinFile}` : '';
    const matches = [];
    for (const s of portalServices) {
      if (!s?.icon) continue;
      if (s.icon === encodedUrl || s.icon === rawUrl || (legacyUrl && s.icon === legacyUrl)) {
        matches.push({ id: s.id, name: s.name, groupId: s.groupId });
      }
    }
    return matches;
  };

  const result = [];
  const seen = new Set();

  // 1. Custom (non-override) icons first so newly uploaded icons appear prominently
  for (const row of customRows) {
    const lower = row.slug.toLowerCase();
    if (BUILTIN_BY_SLUG.has(lower)) continue;
    seen.add(lower);
    result.push({
      slug: row.slug,
      name: row.name,
      category: row.category,
      mimeType: row.mime_type,
      ext: MIME_TO_EXT[row.mime_type] || 'png',
      sizeBytes: row.size_bytes,
      url: iconUrlForSlug(row.slug),
      builtin: false,
      overridden: false,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      referencedBy: refsFor(row.slug),
    });
  }

  // 2. Builtin 31 icons (with any DB override applied)
  for (const b of BUILTIN_ICONS) {
    const lower = b.slug.toLowerCase();
    seen.add(lower);
    const override = customByLower.get(lower);
    if (override) {
      result.push({
        slug: override.slug,
        name: override.name,
        category: override.category,
        mimeType: override.mime_type,
        ext: MIME_TO_EXT[override.mime_type] || 'png',
        sizeBytes: override.size_bytes,
        url: iconUrlForSlug(override.slug),
        legacyUrl: `/portal-icons/${b.file}`,
        builtin: true,
        overridden: true,
        createdAt: override.created_at,
        updatedAt: override.updated_at,
        referencedBy: refsFor(override.slug, b.file),
      });
    } else {
      const fullPath = path.join(config.publicDir, 'portal-icons', b.file);
      let sizeBytes = 0;
      try {
        sizeBytes = fs.statSync(fullPath).size;
      } catch {
        sizeBytes = 0;
      }
      const ext = path.extname(b.file).toLowerCase();
      result.push({
        slug: b.slug,
        name: b.name,
        category: b.category,
        mimeType: EXT_TO_MIME[ext] || 'image/png',
        ext: ext.replace(/^\./, '') || 'png',
        sizeBytes,
        url: iconUrlForSlug(b.slug),
        legacyUrl: `/portal-icons/${b.file}`,
        builtin: true,
        overridden: false,
        createdAt: null,
        updatedAt: null,
        referencedBy: refsFor(b.slug, b.file),
      });
    }
  }

  const categories = Array.from(new Set(result.map((i) => i.category).filter(Boolean)));
  return {
    icons: result,
    categories,
    total: result.length,
    customCount: result.filter((i) => !i.builtin).length,
    builtinCount: result.filter((i) => i.builtin).length,
  };
}

function findIconAsset(db, config, rawSlug) {
  ensureSchema(db);
  const cleaned = String(rawSlug || '').trim();
  if (!cleaned || cleaned.includes('..') || cleaned.includes('/') || cleaned.includes('\\')) {
    return null;
  }

  // Try exact slug match, then strip optional file extension (.png/.svg/.webp/etc.)
  const candidates = [cleaned];
  const stripped = cleaned.replace(/\.(png|svg|webp|jpe?g|gif|ico)$/i, '');
  if (stripped && stripped !== cleaned) candidates.push(stripped);

  for (const cand of candidates) {
    const row = db.db
      .prepare('SELECT * FROM iconhub_icons WHERE LOWER(slug) = LOWER(?) LIMIT 1')
      .get(cand);
    if (row) {
      const fullPath = path.join(getIconsDir(config), row.file_name);
      if (fs.existsSync(fullPath)) {
        return {
          fullPath,
          mimeType: row.mime_type,
          etag: `"${row.sha256.slice(0, 16)}"`,
        };
      }
    }

    const builtin = BUILTIN_BY_SLUG.get(cand.toLowerCase());
    if (builtin) {
      const fullPath = path.join(config.publicDir, 'portal-icons', builtin.file);
      if (fs.existsSync(fullPath)) {
        const ext = path.extname(builtin.file).toLowerCase();
        const stat = fs.statSync(fullPath);
        return {
          fullPath,
          mimeType: EXT_TO_MIME[ext] || 'image/png',
          etag: `"builtin-${builtin.file}-${stat.size}-${Math.floor(stat.mtimeMs)}"`,
        };
      }
    }
  }
  return null;
}

function getEngineConfig(config) {
  const engineUrl = String(config?.iconhubEngineUrl || process.env.ICONHUB_ENGINE_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const engineToken = String(config?.iconhubEngineToken || process.env.ICONHUB_ENGINE_TOKEN || '').trim();
  return { engineUrl, engineToken };
}

function isSafeUpstreamPath(rawPath) {
  const raw = String(rawPath || '');
  if (!raw.startsWith('/') || raw.startsWith('//')) return false;
  if (
    raw.includes('\0') ||
    raw.includes('\\') ||
    /%00/i.test(raw) ||
    /%5c/i.test(raw) ||
    /(?:^|\/|%2f)\.\.(?:$|\/|%2f)/i.test(raw) ||
    /%2e%2e/i.test(raw)
  ) {
    return false;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return false;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return false;
  return !decoded.split('/').some((seg) => seg === '..');
}

function sendLocalIconAsset(req, res, asset) {
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': asset.mimeType,
    'Cache-Control': 'public, max-age=86400',
    ETag: asset.etag,
    'Content-Security-Policy': SVG_SANDBOX_CSP,
  };

  if (req.headers['if-none-match'] === asset.etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  const data = fs.readFileSync(asset.fullPath);
  res.writeHead(200, { ...headers, 'Content-Length': data.length });
  if (req.method === 'HEAD') {
    res.end();
  } else {
    res.end(data);
  }
}

function tryServeLocalIconFallback(req, res, db, config, pathname) {
  if (!pathname.startsWith('/i/')) return false;
  const rawPart = pathname.slice(3);
  if (!rawPart || rawPart.includes('/')) return false;
  const slug = safeDecodeURIComponent(rawPart);
  const asset = findIconAsset(db, config, slug);
  if (!asset) return false;
  sendLocalIconAsset(req, res, asset);
  return true;
}

function injectEmbedHtml(rawHtml) {
  let html = String(rawHtml || '');
  const baseTag = '<base href="/iconhub-embed/">';
  const themeLink = '<link rel="stylesheet" href="/styles/iconhub-embed-theme.css?v=20261220v2">';
  const bridgeScript = '<script src="/js/iconhub-embed-bridge.js?v=20261220v1"></script>';

  if (/<head(?:\s[^>]*)?>/i.test(html)) {
    html = html.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}\n  ${baseTag}`);
  } else {
    html = `${baseTag}\n${html}`;
  }

  if (/<\/head>/i.test(html)) {
    html = html.replace(/<\/head>/i, (m) => `  ${themeLink}\n${m}`);
  } else {
    html = `${themeLink}\n${html}`;
  }

  const appScriptRe =
    /<script\b[^>]*\bsrc\s*=\s*["'](?:\.\/)?app\.js(?:\?[^"']*)?["'][^>]*>\s*<\/script>/i;
  if (appScriptRe.test(html)) {
    html = html.replace(appScriptRe, (m) => `${bridgeScript}\n  ${m}`);
  } else if (/<\/body>/i.test(html)) {
    html = html.replace(/<\/body>/i, (m) => `  ${bridgeScript}\n${m}`);
  } else {
    html = `${html}\n${bridgeScript}`;
  }

  return html;
}

function streamEmbedToEngine({ req, res, targetUrl, method, headers, timeoutMs = EMBED_PROXY_TIMEOUT_MS }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (!settled) {
        settled = true;
        resolve(true);
      }
    };

    let parsedTarget;
    try {
      parsedTarget = new URL(targetUrl);
    } catch {
      if (!res.headersSent) sendError(res, 502, 'Invalid IconHub engine URL');
      return done();
    }

    const transport = parsedTarget.protocol === 'https:' ? https : http;
    const upstreamReq = transport.request(
      parsedTarget,
      {
        method,
        headers,
      },
      (upstreamRes) => {
        const status = upstreamRes.statusCode || 200;
        const outHeaders = {
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'SAMEORIGIN',
          'Referrer-Policy': 'strict-origin-when-cross-origin',
        };
        const passthrough = [
          ['content-type', 'Content-Type'],
          ['content-disposition', 'Content-Disposition'],
          ['content-length', 'Content-Length'],
          ['cache-control', 'Cache-Control'],
          ['etag', 'ETag'],
          ['last-modified', 'Last-Modified'],
        ];
        for (const [src, dst] of passthrough) {
          if (upstreamRes.headers[src] !== undefined) {
            outHeaders[dst] = upstreamRes.headers[src];
          }
        }

        res.writeHead(status, outHeaders);
        if (method === 'HEAD' || status === 204 || status === 304) {
          upstreamRes.resume();
          res.end(done);
          return;
        }

        upstreamRes.on('error', () => {
          if (!res.writableEnded) res.destroy();
          done();
        });
        res.on('finish', done);
        res.on('close', () => {
          if (!res.writableEnded) upstreamReq.destroy();
          done();
        });
        upstreamRes.pipe(res);
      }
    );

    upstreamReq.setTimeout(timeoutMs, () => {
      upstreamReq.destroy(new Error('Upstream request timed out'));
    });

    upstreamReq.on('error', (err) => {
      if (!res.headersSent) {
        sendError(res, 502, `IconHub engine request failed: ${err?.message || 'upstream error'}`);
      } else if (!res.writableEnded) {
        res.destroy();
      }
      done();
    });

    req.on('aborted', () => {
      upstreamReq.destroy();
      done();
    });

    if (method === 'GET' || method === 'HEAD') {
      upstreamReq.end();
    } else {
      req.pipe(upstreamReq);
    }
  });
}

function buildCategoryLabelMap(rawCategories) {
  const map = new Map();
  if (Array.isArray(rawCategories)) {
    for (const c of rawCategories) {
      if (!c || typeof c !== 'object') continue;
      const key = String(c.id ?? c.key ?? c.slug ?? c.value ?? '').trim();
      const label = String(c.label ?? c.name ?? c.title ?? '').trim();
      if (key && label) map.set(key.toLowerCase(), label);
    }
  } else if (rawCategories && typeof rawCategories === 'object') {
    for (const [k, v] of Object.entries(rawCategories)) {
      if (typeof v === 'string' && v.trim()) {
        map.set(k.toLowerCase(), v.trim());
      } else if (v && typeof v === 'object') {
        const label = String(v.label ?? v.name ?? v.title ?? '').trim();
        if (label) map.set(k.toLowerCase(), label);
      }
    }
  }
  return map;
}

function categoryLabelOrRaw(rawCat, categoryMap) {
  if (rawCat && typeof rawCat === 'object') {
    const label = String(rawCat.label ?? rawCat.name ?? rawCat.title ?? rawCat.id ?? '').trim();
    return label || '未分类';
  }
  const raw = String(rawCat || '').trim();
  if (!raw) return '未分类';
  return categoryMap.get(raw.toLowerCase()) || raw;
}

function inferGroupMimeAndSize(g) {
  const variants = Array.isArray(g?.variants) ? g.variants : [];
  const defaultVariant =
    variants.find(
      (v) =>
        v &&
        (v.is_default ||
          v.default ||
          (g.default_variant &&
            (v.id === g.default_variant ||
              v.name === g.default_variant ||
              v.filename === g.default_variant)) ||
          (g.default_url && v.url === g.default_url))
    ) ||
    variants[0] ||
    null;

  let mimeType = String(
    g.mime_type ||
      g.mimeType ||
      defaultVariant?.mime_type ||
      defaultVariant?.mimeType ||
      defaultVariant?.content_type ||
      ''
  )
    .split(';')[0]
    .trim()
    .toLowerCase();

  if (!mimeType) {
    const rawExt = String(
      defaultVariant?.ext ||
        g.ext ||
        defaultVariant?.format ||
        g.format ||
        path.extname(
          String(defaultVariant?.filename || defaultVariant?.file || defaultVariant?.url || g.default_url || '').split('?')[0]
        ) ||
        ''
    )
      .trim()
      .toLowerCase();
    const dotExt = rawExt ? (rawExt.startsWith('.') ? rawExt : `.${rawExt}`) : '';
    mimeType = EXT_TO_MIME[dotExt] || 'image/png';
  }

  const sizeBytes =
    Number(
      g.size_bytes ??
        g.sizeBytes ??
        g.size ??
        defaultVariant?.size_bytes ??
        defaultVariant?.sizeBytes ??
        defaultVariant?.size ??
        0
    ) || 0;

  return {
    mimeType,
    sizeBytes,
    variantsCount: variants.length || 1,
  };
}

async function listEngineIcons(db, config, engineUrl, engineToken, portalRefProvider = null) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), PUBLIC_PROXY_TIMEOUT_MS);
  let data;
  try {
    const headers = { Accept: 'application/json' };
    if (engineToken) headers.Authorization = `Bearer ${engineToken}`;
    const resp = await fetch(`${engineUrl}/api/library`, {
      method: 'GET',
      headers,
      signal: ac.signal,
    });
    if (!resp.ok) {
      const err = new Error(`IconHub engine returned HTTP ${resp.status}`);
      err.statusCode = 502;
      throw err;
    }
    data = await resp.json();
  } catch (err) {
    if (err?.statusCode) throw err;
    const wrapped = new Error(
      err?.name === 'AbortError'
        ? 'IconHub engine request timed out'
        : `Failed to reach IconHub engine: ${err?.message || 'network error'}`
    );
    wrapped.statusCode = 502;
    throw wrapped;
  } finally {
    clearTimeout(timer);
  }

  const rawGroups = Array.isArray(data?.groups)
    ? data.groups
    : Array.isArray(data?.icons)
      ? data.icons
      : Array.isArray(data)
        ? data
        : [];
  const categoryMap = buildCategoryLabelMap(data?.categories);
  const portalServices = readPortalServicesViaProvider(portalRefProvider);

  const refsFor = (slug, builtinFile = '', extraUrl = '') => {
    const encodedUrl = iconUrlForSlug(slug);
    const rawUrl = `/i/${slug}`;
    const legacyUrl = builtinFile ? `/portal-icons/${builtinFile}` : '';
    const matches = [];
    for (const s of portalServices) {
      if (!s?.icon) continue;
      if (
        s.icon === encodedUrl ||
        s.icon === rawUrl ||
        (extraUrl && s.icon === extraUrl) ||
        (legacyUrl && s.icon === legacyUrl)
      ) {
        matches.push({ id: s.id, name: s.name, groupId: s.groupId });
      }
    }
    return matches;
  };

  const icons = [];
  const seen = new Set();

  for (const g of rawGroups) {
    if (!g || typeof g !== 'object' || !g.slug) continue;
    if (
      g.trashed ||
      g.deleted ||
      g.is_trashed ||
      g.deleted_at ||
      g.status === 'trashed' ||
      g.status === 'deleted'
    ) {
      continue;
    }
    const slug = String(g.slug).trim();
    if (!slug) continue;
    seen.add(slug.toLowerCase());
    const { mimeType, sizeBytes, variantsCount } = inferGroupMimeAndSize(g);
    const url = String(g.default_url || iconUrlForSlug(slug));
    icons.push({
      slug,
      name: String(g.name || slug),
      category: categoryLabelOrRaw(g.category, categoryMap),
      url,
      mimeType,
      ext: MIME_TO_EXT[mimeType] || 'png',
      sizeBytes,
      builtin: false,
      engine: 'iconhub-original',
      variantsCount,
      createdAt: g.created_at || g.createdAt || null,
      updatedAt: g.updated_at || g.updatedAt || null,
      referencedBy: refsFor(slug, '', url),
    });
  }

  for (const b of BUILTIN_ICONS) {
    const lower = b.slug.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    const fullPath = path.join(config.publicDir, 'portal-icons', b.file);
    let sizeBytes = 0;
    try {
      sizeBytes = fs.statSync(fullPath).size;
    } catch {
      sizeBytes = 0;
    }
    const ext = path.extname(b.file).toLowerCase();
    icons.push({
      slug: b.slug,
      name: b.name,
      category: b.category,
      url: iconUrlForSlug(b.slug),
      legacyUrl: `/portal-icons/${b.file}`,
      mimeType: EXT_TO_MIME[ext] || 'image/png',
      ext: ext.replace(/^\./, '') || 'png',
      sizeBytes,
      builtin: true,
      overridden: false,
      engine: 'builtin',
      variantsCount: 1,
      createdAt: null,
      updatedAt: null,
      referencedBy: refsFor(b.slug, b.file),
    });
  }

  const categories = Array.from(new Set(icons.map((i) => i.category).filter(Boolean)));
  const customCount = icons.filter((i) => !i.builtin).length;
  const builtinCount = icons.filter((i) => i.builtin).length;
  return {
    ok: true,
    engine: 'iconhub-original',
    total: icons.length,
    customCount,
    builtinCount,
    categories,
    icons,
  };
}

/**
 * Public icon serving: GET/HEAD /i/:slug and (when engine is configured) /icons/*
 * Proxies to external iconhub-engine when ICONHUB_ENGINE_URL is configured,
 * with automatic fallback to local built-in icons on 404 for /i/:slug.
 */
export async function handleIconHubPublic({ req, res, url, pathname, db, config }) {
  const isI = pathname.startsWith('/i/');
  const isIcons = pathname.startsWith('/icons/');
  if (!isI && !isIcons) return false;

  const { engineUrl } = getEngineConfig(config);

  if (!engineUrl) {
    if (!isI) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendError(res, 405, 'Method not allowed');
      return true;
    }
    if (!tryServeLocalIconFallback(req, res, db, config, pathname)) {
      sendError(res, 404, 'Icon not found');
    }
    return true;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(res, 405, 'Method not allowed');
    return true;
  }
  if (!isSafeUpstreamPath(pathname)) {
    sendError(res, 403, 'Forbidden path');
    return true;
  }

  const targetUrlStr = `${engineUrl}${pathname}${url?.search || ''}`;
  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrlStr);
  } catch {
    if (isI && tryServeLocalIconFallback(req, res, db, config, pathname)) return true;
    sendError(res, 502, 'Invalid IconHub engine URL');
    return true;
  }

  const upstreamHeaders = {};
  if (req.headers['if-none-match']) {
    upstreamHeaders['If-None-Match'] = req.headers['if-none-match'];
  }
  if (req.headers['if-modified-since']) {
    upstreamHeaders['If-Modified-Since'] = req.headers['if-modified-since'];
  }

  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (!settled) {
        settled = true;
        resolve(true);
      }
    };

    const transport = parsedTarget.protocol === 'https:' ? https : http;
    const upstreamReq = transport.request(
      parsedTarget,
      {
        method: req.method,
        headers: upstreamHeaders,
      },
      (upstreamRes) => {
        const status = upstreamRes.statusCode || 200;

        if (status === 404 && isI) {
          upstreamRes.resume();
          try {
            if (!tryServeLocalIconFallback(req, res, db, config, pathname)) {
              sendError(res, 404, 'Icon not found');
            }
          } catch (err) {
            sendError(res, err?.statusCode || 400, err?.message || 'Malformed request');
          }
          return done();
        }

        const outHeaders = {
          'X-Content-Type-Options': 'nosniff',
        };
        const passthrough = [
          ['content-type', 'Content-Type'],
          ['etag', 'ETag'],
          ['cache-control', 'Cache-Control'],
          ['content-length', 'Content-Length'],
          ['last-modified', 'Last-Modified'],
        ];
        for (const [src, dst] of passthrough) {
          if (upstreamRes.headers[src] !== undefined) {
            outHeaders[dst] = upstreamRes.headers[src];
          }
        }

        const ct = String(upstreamRes.headers['content-type'] || '').toLowerCase();
        if (ct.includes('svg') || pathname.toLowerCase().endsWith('.svg')) {
          outHeaders['Content-Security-Policy'] = SVG_SANDBOX_CSP;
        }

        res.writeHead(status, outHeaders);
        if (req.method === 'HEAD' || status === 304 || status === 204) {
          upstreamRes.resume();
          res.end(done);
          return;
        }

        upstreamRes.on('error', () => {
          if (!res.writableEnded) res.destroy();
          done();
        });
        res.on('finish', done);
        res.on('close', () => {
          if (!res.writableEnded) upstreamReq.destroy();
          done();
        });
        upstreamRes.pipe(res);
      }
    );

    upstreamReq.setTimeout(PUBLIC_PROXY_TIMEOUT_MS, () => {
      upstreamReq.destroy(new Error('Upstream request timed out'));
    });

    upstreamReq.on('error', () => {
      if (!res.headersSent) {
        try {
          if (isI && tryServeLocalIconFallback(req, res, db, config, pathname)) {
            return done();
          }
        } catch {
          // fall through to 502
        }
        sendError(res, 502, 'IconHub engine unavailable');
      } else if (!res.writableEnded) {
        res.destroy();
      }
      done();
    });

    req.on('aborted', () => {
      upstreamReq.destroy();
      done();
    });

    upstreamReq.end();
  });
}

/**
 * Authenticated IconHub embedded UI & streaming API proxy: /iconhub-embed and /iconhub-embed/*
 */
export async function handleIconHubEmbed({ req, res, url, pathname, config, user }) {
  if (pathname !== '/iconhub-embed' && !pathname.startsWith('/iconhub-embed/')) return false;
  if (!user) {
    sendError(res, 401, 'Authentication required');
    return true;
  }

  const { engineUrl, engineToken } = getEngineConfig(config);
  if (!engineUrl) {
    sendError(res, 503, 'IconHub engine is not configured');
    return true;
  }

  // GET /iconhub-embed -> 302 redirect to /iconhub-embed/
  if (pathname === '/iconhub-embed') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendError(res, 405, 'Method not allowed');
      return true;
    }
    res.writeHead(302, {
      ...SECURITY_HEADERS,
      'X-Frame-Options': 'SAMEORIGIN',
      Location: '/iconhub-embed/',
      'Cache-Control': 'no-store',
    });
    res.end();
    return true;
  }

  // GET /iconhub-embed/ -> fetch engine HTML and inject base, theme CSS, and bridge script
  if (pathname === '/iconhub-embed/') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendError(res, 405, 'Method not allowed');
      return true;
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), PUBLIC_PROXY_TIMEOUT_MS);
    try {
      const headers = { Accept: 'text/html,application/xhtml+xml,*/*' };
      if (engineToken) headers.Authorization = `Bearer ${engineToken}`;
      const upstreamResp = await fetch(`${engineUrl}/${url?.search || ''}`, {
        method: 'GET',
        headers,
        signal: ac.signal,
      });
      if (!upstreamResp.ok) {
        sendError(res, 502, `IconHub engine returned HTTP ${upstreamResp.status}`);
        return true;
      }
      const rawHtml = await upstreamResp.text();
      const html = injectEmbedHtml(rawHtml);
      const buf = Buffer.from(html, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': buf.length,
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': ICONHUB_EMBED_CSP,
      });
      res.end(req.method === 'HEAD' ? undefined : buf);
      return true;
    } catch (err) {
      sendError(
        res,
        502,
        err?.name === 'AbortError'
          ? 'IconHub engine timed out'
          : `IconHub engine unavailable: ${err?.message || 'network error'}`
      );
      return true;
    } finally {
      clearTimeout(timer);
    }
  }

  // ALL /iconhub-embed/api/* and GET /iconhub-embed/* (static assets / docs)
  const upstreamPath = pathname.slice('/iconhub-embed'.length) || '/';
  if (!isSafeUpstreamPath(upstreamPath)) {
    sendError(res, 403, 'Forbidden path');
    return true;
  }

  const isApi = upstreamPath === '/api' || upstreamPath.startsWith('/api/');
  if (!isApi && req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(res, 405, 'Method not allowed');
    return true;
  }

  const upstreamHeaders = {};
  const forwardHeaderNames = [
    ['content-type', 'Content-Type'],
    ['content-length', 'Content-Length'],
    ['transfer-encoding', 'Transfer-Encoding'],
    ['accept', 'Accept'],
    ['if-none-match', 'If-None-Match'],
    ['if-modified-since', 'If-Modified-Since'],
    ['range', 'Range'],
  ];
  for (const [src, dst] of forwardHeaderNames) {
    if (req.headers[src] !== undefined) {
      upstreamHeaders[dst] = req.headers[src];
    }
  }
  if (engineToken) {
    upstreamHeaders.Authorization = `Bearer ${engineToken}`;
  }

  const targetUrl = `${engineUrl}${upstreamPath}${url?.search || ''}`;
  await streamEmbedToEngine({
    req,
    res,
    targetUrl,
    method: req.method,
    headers: upstreamHeaders,
    timeoutMs: EMBED_PROXY_TIMEOUT_MS,
  });
  return true;
}

/**
 * Authenticated IconHub management API: /api/iconhub/*
 */
export async function handleIconHubRoutes({ req, res, pathname, db, config, user, pluginHost }) {
  if (!pathname.startsWith('/api/iconhub/')) return false;
  if (!user) return sendError(res, 401, 'Authentication required');

  const portalRefProvider = resolvePortalRefProvider(db, pluginHost);
  const { engineUrl, engineToken } = getEngineConfig(config);

  // GET /api/iconhub/status
  if (pathname === '/api/iconhub/status' && req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      engine: engineUrl ? 'iconhub-original' : 'builtin',
    });
  }

  // GET /api/iconhub/icons
  if (pathname === '/api/iconhub/icons' && req.method === 'GET') {
    if (engineUrl) {
      const payload = await listEngineIcons(db, config, engineUrl, engineToken, portalRefProvider);
      return sendJson(res, 200, payload);
    }
    ensureSchema(db);
    return sendJson(res, 200, listAllIcons(db, config, portalRefProvider));
  }

  ensureSchema(db);

  // POST /api/iconhub/icons (upload local base64 or fetch remote URL)
  if (pathname === '/api/iconhub/icons' && req.method === 'POST') {
    const body = await readJsonBody(req, MAX_UPLOAD_JSON_BYTES);
    let slug;
    try {
      slug = normalizeSlug(body.slug || body.name);
    } catch (err) {
      return sendError(res, 400, err.message);
    }

    const name = String(body.name || slug).trim().slice(0, 60);
    const category = String(body.category || '自定义图标').trim().slice(0, 32) || '自定义图标';
    if (!name) return sendError(res, 400, '请填写图标名称');

    const existsCustom = db.db
      .prepare('SELECT slug FROM iconhub_icons WHERE LOWER(slug) = LOWER(?)')
      .get(slug);
    if (existsCustom || BUILTIN_BY_SLUG.has(slug.toLowerCase())) {
      return sendError(res, 409, `图标标识「${slug}」已存在，请更换标识或直接编辑该图标`);
    }

    let img;
    try {
      if (body.dataBase64) {
        img = decodeBase64Payload(body.dataBase64, body.mimeType);
      } else if (body.sourceUrl) {
        img = await fetchRemoteIcon(body.sourceUrl);
      } else {
        return sendError(res, 400, '请上传本地图标文件或提供远程图标地址');
      }
    } catch (err) {
      return sendError(res, 400, err.message || '图标内容校验失败');
    }

    const sha256 = crypto.createHash('sha256').update(img.buffer).digest('hex');
    const fileName = `${Date.now()}-${sha256.slice(0, 12)}.${img.ext}`;
    const fullPath = path.join(getIconsDir(config), fileName);
    fs.writeFileSync(fullPath, img.buffer);

    const now = new Date().toISOString();
    db.db
      .prepare(
        `INSERT INTO iconhub_icons
         (slug, name, category, mime_type, file_name, size_bytes, sha256, is_override, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(slug, name, category, img.mimeType, fileName, img.buffer.length, sha256, now, now);

    db.addAudit?.({
      actor: user.username || 'admin',
      module: 'iconhub',
      action: 'iconhub_create',
      target: slug,
      detail: `Uploaded icon ${name} (${img.mimeType}, ${img.buffer.length} B)`,
    });

    return sendJson(res, 201, {
      slug,
      name,
      category,
      mimeType: img.mimeType,
      ext: img.ext,
      sizeBytes: img.buffer.length,
      url: iconUrlForSlug(slug),
      builtin: false,
      overridden: false,
      createdAt: now,
      updatedAt: now,
      referencedBy: [],
    });
  }

  // PUT / DELETE /api/iconhub/icons/:slug
  const itemMatch = pathname.match(/^\/api\/iconhub\/icons\/([^/]+)$/);
  if (!itemMatch) return false;
  const targetSlug = safeDecodeURIComponent(itemMatch[1]);

  if (req.method === 'PUT') {
    const body = await readJsonBody(req, MAX_UPLOAD_JSON_BYTES);
    const existingRow = db.db
      .prepare('SELECT * FROM iconhub_icons WHERE LOWER(slug) = LOWER(?)')
      .get(targetSlug);
    const builtin = BUILTIN_BY_SLUG.get(targetSlug.toLowerCase());

    if (!existingRow && !builtin) {
      return sendError(res, 404, '未找到指定图标');
    }

    let nextSlug = existingRow ? existingRow.slug : builtin.slug;
    if (body.newSlug !== undefined && String(body.newSlug).trim() !== nextSlug) {
      if (builtin) {
        return sendError(res, 400, '内置图标标识不可改名，可修改名称、分组或替换图片');
      }
      try {
        nextSlug = normalizeSlug(body.newSlug);
      } catch (err) {
        return sendError(res, 400, err.message);
      }
      const dup = db.db
        .prepare('SELECT slug FROM iconhub_icons WHERE LOWER(slug) = LOWER(?) AND LOWER(slug) != LOWER(?)')
        .get(nextSlug, existingRow.slug);
      if (dup || BUILTIN_BY_SLUG.has(nextSlug.toLowerCase())) {
        return sendError(res, 409, `目标标识「${nextSlug}」已被占用`);
      }
    }

    const name = String(body.name ?? existingRow?.name ?? builtin?.name ?? nextSlug).trim().slice(0, 60);
    const category =
      String(body.category ?? existingRow?.category ?? builtin?.category ?? '常用应用').trim().slice(0, 32) ||
      '常用应用';
    if (!name) return sendError(res, 400, '图标名称不能为空');

    let mimeType = existingRow?.mime_type || EXT_TO_MIME[path.extname(builtin.file).toLowerCase()] || 'image/png';
    let fileName = existingRow?.file_name || '';
    let sizeBytes = existingRow?.size_bytes || 0;
    let sha256 = existingRow?.sha256 || '';
    const oldFileName = existingRow?.file_name || '';

    if (body.dataBase64 || body.sourceUrl) {
      let img;
      try {
        img = body.dataBase64
          ? decodeBase64Payload(body.dataBase64, body.mimeType)
          : await fetchRemoteIcon(body.sourceUrl);
      } catch (err) {
        return sendError(res, 400, err.message || '图标内容校验失败');
      }
      sha256 = crypto.createHash('sha256').update(img.buffer).digest('hex');
      fileName = `${Date.now()}-${sha256.slice(0, 12)}.${img.ext}`;
      fs.writeFileSync(path.join(getIconsDir(config), fileName), img.buffer);
      mimeType = img.mimeType;
      sizeBytes = img.buffer.length;
    } else if (!existingRow && builtin) {
      // Metadata-only override of builtin icon: copy builtin bytes into dataDir
      const srcPath = path.join(config.publicDir, 'portal-icons', builtin.file);
      const buf = fs.readFileSync(srcPath);
      sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      const ext = path.extname(builtin.file).replace(/^\./, '').toLowerCase() || 'png';
      fileName = `${Date.now()}-${sha256.slice(0, 12)}.${ext}`;
      fs.writeFileSync(path.join(getIconsDir(config), fileName), buf);
      sizeBytes = buf.length;
    }

    const now = new Date().toISOString();
    if (existingRow) {
      db.db
        .prepare(
          `UPDATE iconhub_icons
           SET slug=?, name=?, category=?, mime_type=?, file_name=?, size_bytes=?, sha256=?, updated_at=?
           WHERE slug=?`
        )
        .run(nextSlug, name, category, mimeType, fileName, sizeBytes, sha256, now, existingRow.slug);
      if (oldFileName && oldFileName !== fileName) {
        fs.rmSync(path.join(getIconsDir(config), oldFileName), { force: true });
      }
    } else {
      db.db
        .prepare(
          `INSERT INTO iconhub_icons
           (slug, name, category, mime_type, file_name, size_bytes, sha256, is_override, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
        )
        .run(nextSlug, name, category, mimeType, fileName, sizeBytes, sha256, now, now);
    }

    let portalUpdated = 0;
    let gatewayUpdated = 0;
    if (existingRow && nextSlug !== existingRow.slug && body.updatePortalRefs !== false) {
      const oldIconUrls = [iconUrlForSlug(existingRow.slug), `/i/${existingRow.slug}`];
      const nextIconUrl = iconUrlForSlug(nextSlug);
      portalUpdated = rewritePortalIconRefsViaProvider(portalRefProvider, oldIconUrls, nextIconUrl);
      gatewayUpdated =
        typeof db.rewriteGatewayIconRefs === 'function'
          ? db.rewriteGatewayIconRefs(oldIconUrls, nextIconUrl)
          : 0;
    }

    db.addAudit?.({
      actor: user.username || 'admin',
      module: 'iconhub',
      action: 'iconhub_update',
      target: nextSlug,
      detail: `Updated icon ${name}${portalUpdated ? ` (synced ${portalUpdated} portal refs)` : ''}${gatewayUpdated ? ` (synced ${gatewayUpdated} gateway refs)` : ''}`,
    });

    pluginHost?.capabilityBus?.emit?.('icon:updated', {
      pluginId: 'iconhub',
      slug: nextSlug,
      previousSlug: existingRow?.slug || '',
      name,
      category,
      url: iconUrlForSlug(nextSlug),
      portalUpdated,
      gatewayUpdated,
      updatedAt: now,
    });

    return sendJson(res, 200, {
      slug: nextSlug,
      name,
      category,
      mimeType,
      ext: MIME_TO_EXT[mimeType] || 'png',
      sizeBytes,
      url: iconUrlForSlug(nextSlug),
      builtin: Boolean(builtin),
      overridden: Boolean(builtin),
      updatedAt: now,
      portalUpdated,
      gatewayUpdated,
    });
  }

  if (req.method === 'DELETE') {
    const existingRow = db.db
      .prepare('SELECT * FROM iconhub_icons WHERE LOWER(slug) = LOWER(?)')
      .get(targetSlug);
    const builtin = BUILTIN_BY_SLUG.get(targetSlug.toLowerCase());

    if (!existingRow && !builtin) {
      return sendError(res, 404, '未找到指定图标');
    }
    if (!existingRow && builtin) {
      return sendError(res, 400, '内置默认图标不可删除，可编辑替换或新增自定义图标');
    }

    db.db.prepare('DELETE FROM iconhub_icons WHERE slug = ?').run(existingRow.slug);
    if (existingRow.file_name) {
      fs.rmSync(path.join(getIconsDir(config), existingRow.file_name), { force: true });
    }

    let portalCleared = 0;
    let gatewayCleared = 0;
    if (!builtin) {
      const oldIconUrls = [iconUrlForSlug(existingRow.slug), `/i/${existingRow.slug}`];
      portalCleared = rewritePortalIconRefsViaProvider(portalRefProvider, oldIconUrls, '');
      gatewayCleared =
        typeof db.rewriteGatewayIconRefs === 'function'
          ? db.rewriteGatewayIconRefs(oldIconUrls, '')
          : 0;
    }

    db.addAudit?.({
      actor: user.username || 'admin',
      module: 'iconhub',
      action: builtin ? 'iconhub_reset' : 'iconhub_delete',
      target: existingRow.slug,
      detail: builtin
        ? `Reset builtin icon override ${existingRow.slug}`
        : `Deleted custom icon ${existingRow.slug}${portalCleared ? ` (cleared ${portalCleared} portal refs)` : ''}${gatewayCleared ? ` (cleared ${gatewayCleared} gateway refs)` : ''}`,
    });

    pluginHost?.capabilityBus?.emit?.('icon:deleted', {
      pluginId: 'iconhub',
      slug: existingRow.slug,
      resetOverride: Boolean(builtin),
      portalCleared,
      gatewayCleared,
      deletedAt: new Date().toISOString(),
    });

    return sendJson(res, 200, {
      deleted: true,
      resetToBuiltin: Boolean(builtin),
      slug: existingRow.slug,
      portalCleared,
      gatewayCleared,
    });
  }

  return sendError(res, 405, 'Method not allowed');
}
