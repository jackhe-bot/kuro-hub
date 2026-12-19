import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { isValidHttpUrl } from '../http-utils.mjs';

const execFileAsync = promisify(execFile);

export const ARCHIVE_CATEGORY_PRESETS = Object.freeze({
  role_room_date: '{role}/{room}/{YYYY-MM-DD}/{title}-{shortId}.{ext}',
  room_date: '{room}/{YYYY-MM-DD}/{title}-{shortId}.{ext}',
  category_date: '{category}/{YYYY-MM-DD}/{title}-{shortId}.{ext}',
  date_role: '{YYYY-MM-DD}/{role}/{title}-{shortId}.{ext}',
});

export function resolveArchivePresetKey(pathTemplate = '') {
  const normalized = String(pathTemplate || '').trim();
  if (normalized) {
    for (const [key, tpl] of Object.entries(ARCHIVE_CATEGORY_PRESETS)) {
      if (tpl === normalized) return key;
    }
    if (Object.prototype.hasOwnProperty.call(ARCHIVE_CATEGORY_PRESETS, normalized)) {
      return normalized;
    }
  }
  return 'role_room_date';
}

export const DEFAULT_ARTIFACT_RULES = Object.freeze({
  defaultTargetId: 'target-local-default',
  archivePreset: 'role_room_date',
  pathTemplate: ARCHIVE_CATEGORY_PRESETS.role_room_date,
  mirrorTargetIds: Object.freeze([]),
  autoArchiveGenerated: true,
  autoArchiveUploads: true,
  keepLocalMirror: true,
  retentionEnabled: true,
  retentionDays: 30,
  retentionProtectPinned: true,
  retentionDeleteMode: 'file_and_record', // 'file_and_record' | 'file_only'
  retentionLastRunAt: '',
  retentionLastSummary: null,
});

export const VALID_PROTOCOLS = new Set(['local', 'smb', 'webdav', 'openlist', 's3', 'http']);
export const VALID_ARTIFACT_CATEGORIES = new Set(['image', 'video', 'audio', 'file', 'report', 'code', 'config', 'html']);
export const VALID_ARTIFACT_SOURCES = new Set(['upload', 'generated']);
export const VALID_RETENTION_DELETE_MODES = new Set(['file_and_record', 'file_only']);
export const MAX_UPLOAD_BYTES = 12 * 1024 * 1024; // 12 MB
export const MAX_MEDIA_UPLOAD_BYTES = 48 * 1024 * 1024; // 48 MB
export const MAX_MULTIMODAL_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MB
export const MAX_TEXT_EXCERPT_CHARS = 8000;

const SECRET_CONFIG_KEYS = ['password', 'secretAccessKey', 'bearerToken', 'authHeader'];

const TEXT_EXTENSIONS = new Set([
  'md', 'markdown', 'txt', 'log', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg',
  'env', 'csv', 'tsv', 'xml', 'html', 'htm', 'css', 'scss', 'less', 'js', 'mjs', 'cjs', 'jsx',
  'ts', 'tsx', 'py', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd', 'sql', 'c', 'h', 'cpp', 'hpp',
  'cc', 'go', 'rs', 'java', 'kt', 'rb', 'php', 'dockerfile', 'makefile', 'gitignore', 'nginx',
]);

const CODE_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd',
  'sql', 'c', 'h', 'cpp', 'hpp', 'cc', 'go', 'rs', 'java', 'kt', 'rb', 'php', 'css', 'scss',
  'html', 'htm', 'dockerfile',
]);

const CONFIG_EXTENSIONS = new Set([
  'json', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env', 'xml', 'nginx',
]);

function makeStorageError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function maskSecretValue(value) {
  const str = String(value ?? '').trim();
  if (!str) return '';
  if (str.length <= 6) return '********';
  return `${str.slice(0, 2)}****${str.slice(-4)}`;
}

export function isMaskedSecretValue(value) {
  const str = String(value ?? '').trim();
  if (!str) return true;
  return str.includes('****') || /^\*+$/.test(str);
}

export function maskTargetConfig(config = {}) {
  const src = config && typeof config === 'object' ? { ...config } : {};
  let hasSecret = false;
  for (const key of SECRET_CONFIG_KEYS) {
    const raw = String(src[key] ?? '').trim();
    if (raw) {
      hasSecret = true;
      src[key] = maskSecretValue(raw);
    }
  }
  return { config: src, hasSecret };
}

export function mergeTargetConfigSecrets(newConfig = {}, existingConfig = {}) {
  const next = newConfig && typeof newConfig === 'object' ? { ...newConfig } : {};
  const prev = existingConfig && typeof existingConfig === 'object' ? existingConfig : {};
  for (const key of SECRET_CONFIG_KEYS) {
    if (next[key] === undefined || isMaskedSecretValue(next[key])) {
      if (prev[key]) {
        next[key] = prev[key];
      } else if (next[key] === undefined) {
        delete next[key];
      } else {
        next[key] = '';
      }
    }
  }
  return next;
}

export function sanitizePathSegment(raw, fallback = 'item', maxLen = 48) {
  let s = String(raw ?? '')
    .normalize('NFKC')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"/\\|?*]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.\s]+|[-.\s]+$/g, '');
  if (!s || s === '.' || s === '..') {
    s = fallback;
  }
  if (s.length > maxLen) {
    s = s.slice(0, maxLen).replace(/[-.\s]+$/g, '') || fallback;
  }
  return s;
}

export function sanitizeExt(rawExt, fallback = 'bin') {
  const cleaned = String(rawExt ?? '')
    .trim()
    .toLowerCase()
    .replace(/^\.+/, '')
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 12);
  return cleaned || fallback;
}

export function extractExtFromFilename(filename = '') {
  const base = path.posix.basename(String(filename || '').replace(/\\/g, '/'));
  const idx = base.lastIndexOf('.');
  if (idx <= 0 || idx === base.length - 1) return '';
  return sanitizeExt(base.slice(idx + 1), '');
}

export function extractShortRoomId(roomId = '') {
  const clean = String(roomId || '').trim();
  if (!clean || clean.toLowerCase() === 'global') return '';
  return crypto.createHash('sha256').update(clean).digest('hex').slice(0, 6);
}

export function renderArtifactPath(
  template = DEFAULT_ARTIFACT_RULES.pathTemplate,
  {
    role = '',
    roleName = '',
    roleId = '',
    room = 'global',
    roomId = '',
    type = 'file',
    category = '',
    title = 'artifact',
    shortId = '',
    ext = 'bin',
    now = new Date(),
  } = {}
) {
  const d = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date();
  const yyyy = String(d.getFullYear());
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const ymd = `${yyyy}-${mm}-${dd}`;
  const rawRole = String(role || roleName || roleId || '').trim();
  const safeRole = sanitizePathSegment(rawRole, 'general', 28);
  const safeRoomBase = sanitizePathSegment(room, 'global', 28);
  const roomUid = extractShortRoomId(roomId);
  const safeRoom =
    roomUid && !safeRoomBase.endsWith(`-${roomUid}`) && safeRoomBase !== 'global'
      ? `${safeRoomBase}-${roomUid}`
      : roomUid && safeRoomBase === 'global'
        ? `ch-${roomUid}`
        : safeRoomBase;
  const safeRoomId = sanitizePathSegment(roomId || safeRoom, 'global', 32);
  const safeType = sanitizePathSegment(category || type, 'file', 24).toLowerCase();
  const safeTitle = sanitizePathSegment(title, 'artifact', 48);
  const safeShortId = sanitizePathSegment(
    shortId || crypto.randomBytes(4).toString('hex'),
    '00000000',
    12
  ).toLowerCase();
  const safeExt = sanitizeExt(ext, 'bin');

  const tpl = String(template || DEFAULT_ARTIFACT_RULES.pathTemplate).trim() || DEFAULT_ARTIFACT_RULES.pathTemplate;
  const replaced = tpl
    .replace(/\{role\}/gi, safeRole)
    .replace(/\{room\}/gi, safeRoom)
    .replace(/\{roomId\}/gi, safeRoomId)
    .replace(/\{type\}/gi, safeType)
    .replace(/\{category\}/gi, safeType)
    .replace(/\{YYYY-MM-DD\}/g, ymd)
    .replace(/\{YYYY\}/g, yyyy)
    .replace(/\{MM\}/g, mm)
    .replace(/\{DD\}/g, dd)
    .replace(/\{title\}/gi, safeTitle)
    .replace(/\{shortId\}/gi, safeShortId)
    .replace(/\{ext\}/gi, safeExt);

  const rawSegments = replaced.replace(/\\/g, '/').split('/').filter(Boolean);
  const safeSegments = [];
  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i];
    if (seg === '.' || seg === '..') continue;
    const isLast = i === rawSegments.length - 1;
    if (isLast) {
      // Preserve single extension dot on filename segment
      const dotIdx = seg.lastIndexOf('.');
      if (dotIdx > 0 && dotIdx < seg.length - 1) {
        const stem = sanitizePathSegment(seg.slice(0, dotIdx), safeTitle, 64);
        const fExt = sanitizeExt(seg.slice(dotIdx + 1), safeExt);
        safeSegments.push(`${stem}.${fExt}`);
      } else {
        safeSegments.push(`${sanitizePathSegment(seg, safeTitle, 64)}.${safeExt}`);
      }
    } else {
      safeSegments.push(sanitizePathSegment(seg, 'dir', 48));
    }
  }

  if (safeSegments.length === 0) {
    return `${safeRole}/${safeRoom}/${ymd}/${safeTitle}-${safeShortId}.${safeExt}`;
  }
  return safeSegments.join('/');
}

export function previewArtifactPathTemplate(template = DEFAULT_ARTIFACT_RULES.pathTemplate, sample = {}) {
  return renderArtifactPath(template, {
    role: sample.role || sample.roleName || sample.roleId || '开发员',
    room: sample.room || '家庭网络中枢协作室',
    roomId: sample.roomId || 'room-demo-01',
    type: sample.type || 'report',
    title: sample.title || '巡检分析报告',
    shortId: sample.shortId || 'a1b2c3d4',
    ext: sample.ext || 'md',
    now: sample.now || new Date(),
  });
}

export function detectImageMagic(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  // GIF: GIF87a or GIF89a
  if (
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) &&
    buffer[5] === 0x61
  ) {
    return { mimeType: 'image/gif', ext: 'gif' };
  }
  // WebP: RIFF....WEBP
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }
  return null;
}

export function validateImageIfApplicable(buffer, declaredMime = '', ext = '') {
  const lowerMime = String(declaredMime || '').trim().toLowerCase().split(';')[0];
  const lowerExt = sanitizeExt(ext, '');
  if (lowerMime === 'image/svg+xml' || lowerExt === 'svg') {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw makeStorageError(400, 'SVG 图片内容不能为空');
    }
    const head = buffer.subarray(0, Math.min(buffer.length, 4096)).toString('utf8');
    if (head.includes('\u0000') || !/<svg\b/i.test(head)) {
      throw makeStorageError(400, 'SVG 文件头校验失败：未检测到合法的 <svg> 根元素');
    }
    return { isImage: true, mimeType: 'image/svg+xml', ext: 'svg' };
  }
  const isDeclaredImage =
    lowerMime.startsWith('image/') ||
    ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(lowerExt);
  if (!isDeclaredImage) {
    return { isImage: false, mimeType: lowerMime, ext: lowerExt };
  }
  const magic = detectImageMagic(buffer);
  if (!magic) {
    throw makeStorageError(400, '图片文件头魔数校验失败：仅支持真实 PNG / JPEG / GIF / WebP / SVG 图片');
  }
  return { isImage: true, mimeType: magic.mimeType, ext: magic.ext };
}

export function isTextLikeArtifact(mimeType = '', ext = '') {
  const lowerMime = String(mimeType || '').trim().toLowerCase().split(';')[0];
  const lowerExt = sanitizeExt(ext, '');
  if (
    lowerMime.startsWith('text/') ||
    lowerMime === 'application/json' ||
    lowerMime === 'application/xml' ||
    lowerMime === 'application/yaml' ||
    lowerMime === 'application/x-yaml' ||
    lowerMime === 'application/javascript' ||
    lowerMime === 'application/typescript'
  ) {
    return true;
  }
  return TEXT_EXTENSIONS.has(lowerExt);
}

export function extractTextExcerpt(buffer, maxChars = MAX_TEXT_EXCERPT_CHARS) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return '';
  const sample = buffer.subarray(0, Math.min(buffer.length, maxChars * 4));
  // Strip NUL bytes safely
  const text = sample.toString('utf8').replace(/\u0000/g, '');
  return text.slice(0, maxChars);
}

export function inferArtifactCategory({ mimeType = '', ext = '', source = 'upload' } = {}) {
  const lowerMime = String(mimeType || '').trim().toLowerCase().split(';')[0];
  const lowerExt = sanitizeExt(ext, '');
  if (lowerMime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(lowerExt)) return 'image';
  if (lowerMime.startsWith('video/') || ['mp4', 'webm', 'mov', 'm4v', 'mkv'].includes(lowerExt)) return 'video';
  if (lowerMime.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].includes(lowerExt)) return 'audio';
  if (lowerExt === 'html' || lowerExt === 'htm' || lowerMime === 'text/html') return 'html';
  if (CONFIG_EXTENSIONS.has(lowerExt) || lowerMime === 'application/json') return 'config';
  if (CODE_EXTENSIONS.has(lowerExt)) return 'code';
  if (lowerExt === 'md' || lowerExt === 'markdown') {
    return source === 'generated' ? 'report' : 'file';
  }
  return source === 'generated' ? 'report' : 'file';
}

export function inferMimeFromExt(ext = '') {
  const e = sanitizeExt(ext, '');
  const map = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    m4v: 'video/x-m4v',
    mkv: 'video/x-matroska',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    m4a: 'audio/mp4',
    flac: 'audio/flac',
    aac: 'audio/aac',
    md: 'text/markdown; charset=utf-8',
    markdown: 'text/markdown; charset=utf-8',
    txt: 'text/plain; charset=utf-8',
    log: 'text/plain; charset=utf-8',
    json: 'application/json; charset=utf-8',
    yaml: 'text/yaml; charset=utf-8',
    yml: 'text/yaml; charset=utf-8',
    xml: 'application/xml; charset=utf-8',
    csv: 'text/csv; charset=utf-8',
    html: 'text/html; charset=utf-8',
    htm: 'text/html; charset=utf-8',
    css: 'text/css; charset=utf-8',
    js: 'text/javascript; charset=utf-8',
    mjs: 'text/javascript; charset=utf-8',
    ts: 'text/plain; charset=utf-8',
    py: 'text/plain; charset=utf-8',
    sh: 'text/plain; charset=utf-8',
    sql: 'text/plain; charset=utf-8',
    pdf: 'application/pdf',
  };
  return map[e] || 'application/octet-stream';
}

export function buildSafeContentDisposition(filename = 'artifact', { download = false } = {}) {
  const cleanName = String(filename || 'artifact').replace(/[\x00-\x1f\x7f"\\]/g, '_').trim() || 'artifact';
  const asciiFallback = cleanName.replace(/[^\x20-\x7e]/g, '_').replace(/['";]/g, '_') || 'artifact';
  const encoded = encodeURIComponent(cleanName).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  const type = download ? 'attachment' : 'inline';
  return `${type}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

// =============================================================================
// Local Disk Path Guard
// =============================================================================

export function resolveSafeLocalPath(rootDir, storagePath) {
  const resolvedRoot = path.resolve(String(rootDir || ''));
  if (!resolvedRoot) {
    throw makeStorageError(400, '本地存储根目录无效');
  }
  const normalizedRel = String(storagePath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (!normalizedRel) {
    throw makeStorageError(400, '产物存储路径不能为空');
  }
  const segments = normalizedRel.split('/');
  if (segments.some((seg) => seg === '..' || seg === '.' || seg === '')) {
    throw makeStorageError(400, '检测到非法路径穿越片段');
  }
  const resolvedTarget = path.resolve(resolvedRoot, ...segments);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw makeStorageError(400, '产物目标路径超出安全根目录边界');
  }
  return { rootDir: resolvedRoot, absolutePath: resolvedTarget, storagePath: normalizedRel };
}

export async function pruneEmptyParentDirs(filePath, stopRootDir) {
  const rawFile = String(filePath || '').trim();
  const rawStop = String(stopRootDir || '').trim();
  if (!rawFile || !rawStop) return 0;

  const resolvedStop = path.resolve(rawStop);
  let cur = path.dirname(path.resolve(rawFile));
  let removed = 0;

  for (let depth = 0; depth < 32; depth++) {
    const rel = path.relative(resolvedStop, cur);
    if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
      break;
    }
    try {
      const entries = await fs.readdir(cur);
      if (entries.length > 0) break;
      await fs.rmdir(cur);
      removed += 1;
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        break;
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  return removed;
}

// =============================================================================
// Protocol 1: Local Disk Adapter
// =============================================================================

function createLocalAdapter(config = {}, { defaultRootDir } = {}) {
  const rootDir = path.resolve(String(config.rootDir || defaultRootDir || path.resolve(process.cwd(), 'data', 'artifacts')));

  return {
    protocol: 'local',
    rootDir,
    async putObject({ storagePath, buffer }) {
      const { absolutePath, storagePath: cleanPath } = resolveSafeLocalPath(rootDir, storagePath);
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, buffer);
      return {
        storagePath: cleanPath,
        absolutePath,
        sizeBytes: buffer.length,
      };
    },
    async getObject({ storagePath, absolutePath }) {
      let targetPath = '';
      if (storagePath) {
        targetPath = resolveSafeLocalPath(rootDir, storagePath).absolutePath;
      } else if (absolutePath) {
        const rel = path.relative(rootDir, path.resolve(absolutePath));
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
          throw makeStorageError(400, '产物文件路径超出安全根目录');
        }
        targetPath = path.resolve(absolutePath);
      } else {
        throw makeStorageError(404, '产物文件路径缺失');
      }
      try {
        return await fs.readFile(targetPath);
      } catch (err) {
        if (err?.code === 'ENOENT') {
          throw makeStorageError(404, '本地磁盘产物文件不存在');
        }
        throw makeStorageError(500, `读取本地产物失败：${err?.message || err}`);
      }
    },
    async deleteObject({ storagePath, absolutePath }) {
      let targetPath = '';
      if (storagePath) {
        targetPath = resolveSafeLocalPath(rootDir, storagePath).absolutePath;
      } else if (absolutePath) {
        const rel = path.relative(rootDir, path.resolve(absolutePath));
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
          targetPath = path.resolve(absolutePath);
        }
      }
      if (!targetPath) return { deleted: false };
      try {
        await fs.unlink(targetPath);
        await pruneEmptyParentDirs(targetPath, rootDir);
        return { deleted: true };
      } catch (err) {
        if (err?.code === 'ENOENT') {
          await pruneEmptyParentDirs(targetPath, rootDir);
          return { deleted: false };
        }
        throw makeStorageError(500, `删除本地产物失败：${err?.message || err}`);
      }
    },
    async testConnection() {
      const start = Date.now();
      await fs.mkdir(rootDir, { recursive: true });
      const probeFile = path.join(rootDir, `.probe-${crypto.randomBytes(4).toString('hex')}.tmp`);
      await fs.writeFile(probeFile, 'ok');
      await fs.unlink(probeFile);
      return {
        ok: true,
        latencyMs: Date.now() - start,
        message: `本地目录可读写：${rootDir}`,
      };
    },
  };
}

// =============================================================================
// Protocol 2: WebDAV Adapter (Nextcloud / Alist / OpenList / Synology)
// =============================================================================

function encodePathSegments(relPath) {
  return String(relPath || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function buildWebdavHeaders(config = {}, extra = {}) {
  const headers = { ...extra };
  const bearer = String(config.bearerToken || '').trim();
  const user = String(config.username || '').trim();
  const pass = String(config.password ?? '');
  if (bearer) {
    headers.Authorization = bearer.toLowerCase().startsWith('bearer ') ? bearer : `Bearer ${bearer}`;
  } else if (user) {
    headers.Authorization = `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
  }
  return headers;
}

function createWebdavAdapter(config = {}) {
  const baseUrl = String(config.baseUrl || '').trim().replace(/\/+$/, '');
  if (!baseUrl || !isValidHttpUrl(baseUrl, { allowEmpty: false })) {
    throw makeStorageError(400, 'WebDAV baseUrl 无效，需以 http:// 或 https:// 开头');
  }
  const rootPath = String(config.rootPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const timeoutMs = Number(config.timeoutMs) > 1000 ? Number(config.timeoutMs) : 20000;

  const buildUrl = (relPath = '') => {
    const combined = [rootPath, String(relPath || '').replace(/^\/+/, '')].filter(Boolean).join('/');
    const encoded = encodePathSegments(combined);
    return encoded ? `${baseUrl}/${encoded}` : `${baseUrl}/`;
  };

  async function ensureParentDirs(storagePath) {
    const combined = [rootPath, String(storagePath || '').replace(/^\/+/, '')].filter(Boolean).join('/');
    const parts = combined.split('/').filter(Boolean);
    if (parts.length <= 1) return;
    let cur = '';
    for (let i = 0; i < parts.length - 1; i++) {
      cur = cur ? `${cur}/${parts[i]}` : parts[i];
      const dirUrl = `${baseUrl}/${encodePathSegments(cur)}/`;
      const res = await fetch(dirUrl, {
        method: 'MKCOL',
        headers: buildWebdavHeaders(config),
        signal: AbortSignal.timeout(timeoutMs),
      });
      // 201 Created, 405 Method Not Allowed (already exists), 301/302/200/409 ok
      if (![200, 201, 204, 301, 302, 405, 409].includes(res.status)) {
        throw makeStorageError(502, `WebDAV MKCOL 失败（HTTP ${res.status}）: ${cur}`);
      }
    }
  }

  return {
    protocol: 'webdav',
    async putObject({ storagePath, buffer, contentType = 'application/octet-stream' }) {
      await ensureParentDirs(storagePath);
      const url = buildUrl(storagePath);
      const res = await fetch(url, {
        method: 'PUT',
        headers: buildWebdavHeaders(config, {
          'Content-Type': contentType,
          'Content-Length': String(buffer.length),
        }),
        body: buffer,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw makeStorageError(502, `WebDAV 上传失败（HTTP ${res.status}）`);
      }
      return {
        storagePath,
        absolutePath: url,
        sizeBytes: buffer.length,
      };
    },
    async getObject({ storagePath }) {
      const url = buildUrl(storagePath);
      const res = await fetch(url, {
        method: 'GET',
        headers: buildWebdavHeaders(config),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 404) {
        throw makeStorageError(404, 'WebDAV 远端产物不存在');
      }
      if (!res.ok) {
        throw makeStorageError(502, `WebDAV 下载失败（HTTP ${res.status}）`);
      }
      return Buffer.from(await res.arrayBuffer());
    },
    async deleteObject({ storagePath }) {
      const url = buildUrl(storagePath);
      const res = await fetch(url, {
        method: 'DELETE',
        headers: buildWebdavHeaders(config),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 404) return { deleted: false };
      if (!res.ok) {
        throw makeStorageError(502, `WebDAV 删除失败（HTTP ${res.status}）`);
      }
      return { deleted: true };
    },
    async testConnection() {
      const start = Date.now();
      const targetUrl = buildUrl('');
      let res = await fetch(targetUrl, {
        method: 'PROPFIND',
        headers: buildWebdavHeaders(config, { Depth: '0' }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 405 || res.status === 501) {
        res = await fetch(targetUrl, {
          method: 'OPTIONS',
          headers: buildWebdavHeaders(config),
          signal: AbortSignal.timeout(timeoutMs),
        });
      }
      const latencyMs = Date.now() - start;
      if (res.status === 401 || res.status === 403) {
        return { ok: false, latencyMs, statusCode: res.status, message: `WebDAV 鉴权失败（HTTP ${res.status}）` };
      }
      if (res.status >= 200 && res.status < 300) {
        return { ok: true, latencyMs, statusCode: res.status, message: `WebDAV 连接成功（HTTP ${res.status}）` };
      }
      return { ok: false, latencyMs, statusCode: res.status, message: `WebDAV 响应异常（HTTP ${res.status}）` };
    },
  };
}

// =============================================================================
// Protocol 3: S3-Compatible Adapter with Pure node:crypto AWS Signature V4
// =============================================================================

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeCanonicalS3Path(pathname) {
  const parts = String(pathname || '/').split('/');
  return parts.map((seg) => encodeRfc3986(seg)).join('/') || '/';
}

export function signS3Request({
  method,
  url,
  region = 'us-east-1',
  service = 's3',
  accessKeyId,
  secretAccessKey,
  payload = Buffer.alloc(0),
  contentType = '',
  now = new Date(),
}) {
  const parsed = new URL(url);
  const amzDate = now
    .toISOString()
    .replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Buffer(Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload || ''), 'utf8'));

  const canonicalHeadersMap = new Map();
  canonicalHeadersMap.set('host', parsed.host);
  if (contentType) {
    canonicalHeadersMap.set('content-type', contentType);
  }
  canonicalHeadersMap.set('x-amz-content-sha256', payloadHash);
  canonicalHeadersMap.set('x-amz-date', amzDate);

  const sortedHeaderKeys = [...canonicalHeadersMap.keys()].sort();
  const canonicalHeaders = sortedHeaderKeys
    .map((k) => `${k}:${String(canonicalHeadersMap.get(k)).trim()}\n`)
    .join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const queryPairs = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    queryPairs.push([encodeRfc3986(k), encodeRfc3986(v)]);
  }
  queryPairs.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  const canonicalQueryString = queryPairs.map(([k, v]) => `${k}=${v}`).join('&');
  const canonicalUri = encodeCanonicalS3Path(parsed.pathname);

  const canonicalRequest = [
    String(method || 'GET').toUpperCase(),
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    crypto.createHash('sha256').update(canonicalRequest, 'utf8').digest('hex'),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers = {
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    Authorization: authorization,
  };
  if (contentType) {
    headers['Content-Type'] = contentType;
  }
  return { headers, amzDate, credentialScope, signature, canonicalRequest };
}

function createS3Adapter(config = {}) {
  const endpoint = String(config.endpoint || '').trim().replace(/\/+$/, '');
  if (!endpoint || !isValidHttpUrl(endpoint, { allowEmpty: false })) {
    throw makeStorageError(400, 'S3 endpoint 无效，需以 http:// 或 https:// 开头');
  }
  const bucket = String(config.bucket || '').trim();
  if (!bucket) {
    throw makeStorageError(400, 'S3 bucket 必填');
  }
  const accessKeyId = String(config.accessKeyId || '').trim();
  const secretAccessKey = String(config.secretAccessKey || '').trim();
  if (!accessKeyId || !secretAccessKey) {
    throw makeStorageError(400, 'S3 accessKeyId 与 secretAccessKey 必填');
  }
  const region = String(config.region || 'us-east-1').trim() || 'us-east-1';
  const prefix = String(config.prefix || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const forcePathStyle = config.forcePathStyle !== false;
  const timeoutMs = Number(config.timeoutMs) > 1000 ? Number(config.timeoutMs) : 20000;

  const buildObjectUrl = (storagePath = '') => {
    const parsedEndpoint = new URL(endpoint);
    const key = [prefix, String(storagePath || '').replace(/^\/+/, '')].filter(Boolean).join('/');
    const encodedKey = encodePathSegments(key);
    if (forcePathStyle) {
      const basePath = parsedEndpoint.pathname.replace(/\/+$/, '');
      const fullPath = encodedKey
        ? `${basePath}/${encodeURIComponent(bucket)}/${encodedKey}`
        : `${basePath}/${encodeURIComponent(bucket)}`;
      return `${parsedEndpoint.origin}${fullPath}`;
    }
    const vhostOrigin = `${parsedEndpoint.protocol}//${bucket}.${parsedEndpoint.host}`;
    return encodedKey ? `${vhostOrigin}/${encodedKey}` : `${vhostOrigin}/`;
  };

  return {
    protocol: 's3',
    async putObject({ storagePath, buffer, contentType = 'application/octet-stream' }) {
      const url = buildObjectUrl(storagePath);
      const { headers } = signS3Request({
        method: 'PUT',
        url,
        region,
        accessKeyId,
        secretAccessKey,
        payload: buffer,
        contentType,
      });
      const res = await fetch(url, {
        method: 'PUT',
        headers: { ...headers, 'Content-Length': String(buffer.length) },
        body: buffer,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw makeStorageError(502, `S3 上传失败（HTTP ${res.status}）`);
      }
      return {
        storagePath,
        absolutePath: url,
        sizeBytes: buffer.length,
      };
    },
    async getObject({ storagePath }) {
      const url = buildObjectUrl(storagePath);
      const { headers } = signS3Request({
        method: 'GET',
        url,
        region,
        accessKeyId,
        secretAccessKey,
      });
      const res = await fetch(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 404) {
        throw makeStorageError(404, 'S3 对象不存在');
      }
      if (!res.ok) {
        throw makeStorageError(502, `S3 读取失败（HTTP ${res.status}）`);
      }
      return Buffer.from(await res.arrayBuffer());
    },
    async deleteObject({ storagePath }) {
      const url = buildObjectUrl(storagePath);
      const { headers } = signS3Request({
        method: 'DELETE',
        url,
        region,
        accessKeyId,
        secretAccessKey,
      });
      const res = await fetch(url, {
        method: 'DELETE',
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 404) return { deleted: false };
      if (!res.ok) {
        throw makeStorageError(502, `S3 删除失败（HTTP ${res.status}）`);
      }
      return { deleted: true };
    },
    async testConnection() {
      const start = Date.now();
      const url = buildObjectUrl('');
      const { headers } = signS3Request({
        method: 'HEAD',
        url,
        region,
        accessKeyId,
        secretAccessKey,
      });
      const res = await fetch(url, {
        method: 'HEAD',
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const latencyMs = Date.now() - start;
      if (res.status === 401 || res.status === 403) {
        return { ok: false, latencyMs, statusCode: res.status, message: `S3 签名鉴权失败（HTTP ${res.status}）` };
      }
      if (res.status >= 200 && res.status < 300) {
        return { ok: true, latencyMs, statusCode: res.status, message: `S3 Bucket "${bucket}" 连接成功` };
      }
      return { ok: false, latencyMs, statusCode: res.status, message: `S3 探测返回 HTTP ${res.status}` };
    },
  };
}

// =============================================================================
// Protocol 4: Custom External HTTP / Webhook Adapter
// =============================================================================

function expandHttpTemplate(tpl, { id = '', storagePath = '', filename = '' } = {}) {
  const cleanTpl = String(tpl || '').trim();
  if (!cleanTpl) return '';
  return cleanTpl
    .replace(/\{path\}/gi, encodePathSegments(storagePath))
    .replace(/\{id\}/gi, encodeURIComponent(String(id || '')))
    .replace(/\{filename\}/gi, encodeURIComponent(String(filename || '')));
}

function buildCustomHttpHeaders(config = {}, extra = {}) {
  const headers = { ...extra };
  if (config.headersJson) {
    try {
      const parsed =
        typeof config.headersJson === 'string'
          ? JSON.parse(config.headersJson)
          : config.headersJson;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (k && v !== undefined && v !== null) {
            headers[String(k).trim()] = String(v);
          }
        }
      }
    } catch {
      // Ignore malformed optional headersJson
    }
  }
  const authHeader = String(config.authHeader || '').trim();
  if (authHeader) {
    const colonIdx = authHeader.indexOf(':');
    if (
      colonIdx > 0 &&
      !/^(?:bearer|basic)\s/i.test(authHeader) &&
      /^[a-zA-Z0-9-]+$/.test(authHeader.slice(0, colonIdx).trim())
    ) {
      headers[authHeader.slice(0, colonIdx).trim()] = authHeader.slice(colonIdx + 1).trim();
    } else {
      headers.Authorization = authHeader;
    }
  }
  return headers;
}

function createHttpAdapter(config = {}) {
  const uploadUrlTpl = String(config.uploadUrl || '').trim();
  if (!uploadUrlTpl || !isValidHttpUrl(uploadUrlTpl.replace(/\{[a-z]+\}/gi, 'x'), { allowEmpty: false })) {
    throw makeStorageError(400, 'HTTP uploadUrl 无效，需以 http:// 或 https:// 开头');
  }
  const uploadMethod = String(config.uploadMethod || 'PUT').toUpperCase() === 'POST' ? 'POST' : 'PUT';
  const downloadUrlTpl = String(config.downloadUrlTemplate || '').trim();
  const deleteUrlTpl = String(config.deleteUrlTemplate || '').trim();
  const testUrl = String(config.testUrl || '').trim();
  const timeoutMs = Number(config.timeoutMs) > 1000 ? Number(config.timeoutMs) : 20000;

  return {
    protocol: 'http',
    async putObject({ id = '', storagePath, filename = '', buffer, contentType = 'application/octet-stream' }) {
      const url = expandHttpTemplate(uploadUrlTpl, { id, storagePath, filename });
      const res = await fetch(url, {
        method: uploadMethod,
        headers: buildCustomHttpHeaders(config, {
          'Content-Type': contentType,
          'X-Artifact-Id': String(id || ''),
          'X-Artifact-Path': String(storagePath || ''),
          'X-Artifact-Filename': encodeURIComponent(String(filename || '')),
        }),
        body: buffer,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw makeStorageError(502, `外置 HTTP 上传失败（HTTP ${res.status}）`);
      }
      return {
        storagePath,
        absolutePath: downloadUrlTpl ? expandHttpTemplate(downloadUrlTpl, { id, storagePath, filename }) : url,
        sizeBytes: buffer.length,
      };
    },
    async getObject({ id = '', storagePath, filename = '' }) {
      const url = expandHttpTemplate(downloadUrlTpl || uploadUrlTpl, { id, storagePath, filename });
      const res = await fetch(url, {
        method: 'GET',
        headers: buildCustomHttpHeaders(config),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 404) {
        throw makeStorageError(404, '外置 HTTP 产物不存在');
      }
      if (!res.ok) {
        throw makeStorageError(502, `外置 HTTP 读取失败（HTTP ${res.status}）`);
      }
      return Buffer.from(await res.arrayBuffer());
    },
    async deleteObject({ id = '', storagePath, filename = '' }) {
      if (!deleteUrlTpl) return { deleted: false };
      const url = expandHttpTemplate(deleteUrlTpl, { id, storagePath, filename });
      const res = await fetch(url, {
        method: 'DELETE',
        headers: buildCustomHttpHeaders(config),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 404) return { deleted: false };
      if (!res.ok) {
        throw makeStorageError(502, `外置 HTTP 删除失败（HTTP ${res.status}）`);
      }
      return { deleted: true };
    },
    async testConnection() {
      const start = Date.now();
      const probeUrl = testUrl || expandHttpTemplate(uploadUrlTpl, { id: 'probe', storagePath: 'probe', filename: 'probe' });
      const res = await fetch(probeUrl, {
        method: 'GET',
        headers: buildCustomHttpHeaders(config),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const latencyMs = Date.now() - start;
      if (res.status === 401 || res.status === 403) {
        return { ok: false, latencyMs, statusCode: res.status, message: `外置 HTTP 鉴权失败（HTTP ${res.status}）` };
      }
      if (res.status >= 200 && res.status < 400) {
        return { ok: true, latencyMs, statusCode: res.status, message: `外置 HTTP 连接成功（HTTP ${res.status}）` };
      }
      return { ok: false, latencyMs, statusCode: res.status, message: `外置 HTTP 响应异常（HTTP ${res.status}）` };
    },
  };
}

// =============================================================================
// Protocol 5: OpenList / AList v3 Native HTTP API Adapter
// =============================================================================

function normalizeOpenListPath(rawPath, { fallback = '/kuro-artifacts', label = 'OpenList 路径' } = {}) {
  const raw = String(rawPath ?? '').trim();
  const effective = raw || fallback;
  const cleaned = effective.replace(/\\/g, '/');
  if (/[\x00-\x1f\x7f]/.test(cleaned)) {
    throw makeStorageError(400, `${label}包含非法控制字符`);
  }
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.some((seg) => seg === '..' || seg === '.')) {
    throw makeStorageError(400, `${label}包含非法路径穿越片段`);
  }
  return parts.length > 0 ? `/${parts.join('/')}` : '/';
}

async function safeReadJson(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function createOpenListAdapter(config = {}) {
  const baseUrl = String(config.baseUrl || '').trim().replace(/\/+$/, '');
  if (!baseUrl || !isValidHttpUrl(baseUrl, { allowEmpty: false })) {
    throw makeStorageError(400, 'OpenList baseUrl 无效，需以 http:// 或 https:// 开头');
  }
  const rootPath = normalizeOpenListPath(config.rootPath, {
    fallback: '/kuro-artifacts',
    label: 'OpenList rootPath',
  });
  const authMode = String(config.authMode || '').trim().toLowerCase() === 'password' ? 'password' : 'token';
  const bearerToken = String(config.bearerToken || '').trim();
  const username = String(config.username || '').trim();
  const password = String(config.password ?? '');
  const timeoutMs = Number(config.timeoutMs) > 1000 ? Number(config.timeoutMs) : 20000;

  let cachedLoginToken = '';

  const buildRemotePath = (relPath = '') => {
    const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel) return rootPath;
    if (/[\x00-\x1f\x7f]/.test(cleanRel)) {
      throw makeStorageError(400, 'OpenList 产物路径包含非法控制字符');
    }
    const parts = cleanRel.split('/').filter(Boolean);
    if (parts.some((seg) => seg === '..' || seg === '.')) {
      throw makeStorageError(400, 'OpenList 产物路径包含非法路径穿越片段');
    }
    if (parts.length === 0) return rootPath;
    return rootPath === '/' ? `/${parts.join('/')}` : `${rootPath}/${parts.join('/')}`;
  };

  async function getAuthToken({ forceRefresh = false } = {}) {
    if (authMode !== 'password' && bearerToken) {
      return bearerToken;
    }
    if (!forceRefresh && cachedLoginToken) {
      return cachedLoginToken;
    }
    if (username || authMode === 'password') {
      if (!username) {
        throw makeStorageError(400, 'OpenList 账号密码认证需要填写 username');
      }
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const json = await safeReadJson(res);
      if (!res.ok || json?.code !== 200 || !json?.data?.token) {
        throw makeStorageError(
          401,
          `OpenList 登录鉴权失败：${json?.message || `HTTP ${res.status}`}`
        );
      }
      cachedLoginToken = String(json.data.token).trim();
      return cachedLoginToken;
    }
    return '';
  }

  function buildAuthHeaders(token, extra = {}) {
    return {
      ...(token ? { Authorization: token } : {}),
      ...extra,
    };
  }

  async function ensureDir(remoteDir, token) {
    const targetDir = normalizeOpenListPath(remoteDir, { fallback: rootPath, label: 'OpenList 目录' });
    if (targetDir === '/') return;
    const rootParts = rootPath === '/' ? [] : rootPath.split('/').filter(Boolean);
    const targetParts = targetDir.split('/').filter(Boolean);
    const dirsToEnsure = [];
    if (rootPath !== '/') {
      dirsToEnsure.push(rootPath);
    }
    let startIdx = rootParts.length;
    // If targetDir is somehow not under rootPath, fall back to full segment walk
    for (let i = 0; i < rootParts.length; i++) {
      if (targetParts[i] !== rootParts[i]) {
        startIdx = 0;
        dirsToEnsure.length = 0;
        break;
      }
    }
    for (let i = startIdx; i < targetParts.length; i++) {
      dirsToEnsure.push(`/${targetParts.slice(0, i + 1).join('/')}`);
    }

    for (const dirPath of dirsToEnsure) {
      const res = await fetch(`${baseUrl}/api/fs/mkdir`, {
        method: 'POST',
        headers: buildAuthHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ path: dirPath }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const json = await safeReadJson(res);
      const code = Number(json?.code ?? res.status);
      const msg = String(json?.message || '');
      const alreadyExists =
        res.status === 409 || /exist|already|已存在/i.test(msg);
      if (code !== 200 && !alreadyExists) {
        throw makeStorageError(
          502,
          `OpenList 创建目录失败（${dirPath}）：${msg || `HTTP ${res.status}`}`
        );
      }
    }
  }

  return {
    protocol: 'openlist',
    async putObject({ storagePath, buffer, contentType = 'application/octet-stream' }) {
      const fullRemotePath = buildRemotePath(storagePath);
      const parentDir = path.posix.dirname(fullRemotePath);
      const token = await getAuthToken();
      await ensureDir(parentDir, token);
      const res = await fetch(`${baseUrl}/api/fs/put`, {
        method: 'PUT',
        headers: buildAuthHeaders(token, {
          'File-Path': encodeURIComponent(fullRemotePath),
          'Content-Type': contentType || 'application/octet-stream',
          'Content-Length': String(buffer.length),
          'As-Task': 'false',
        }),
        body: buffer,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const json = await safeReadJson(res);
      if (!res.ok || json?.code !== 200) {
        throw makeStorageError(
          502,
          `OpenList 上传失败：${json?.message || `HTTP ${res.status}`}`
        );
      }
      return {
        storagePath,
        absolutePath: fullRemotePath,
        sizeBytes: buffer.length,
      };
    },
    async getObject({ storagePath }) {
      const fullRemotePath = buildRemotePath(storagePath);
      const token = await getAuthToken();
      const metaRes = await fetch(`${baseUrl}/api/fs/get`, {
        method: 'POST',
        headers: buildAuthHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ path: fullRemotePath }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const metaJson = await safeReadJson(metaRes);
      if (
        metaRes.status === 404 ||
        (metaJson?.code && metaJson.code !== 200 && /not found|no such|不存在/i.test(String(metaJson.message || '')))
      ) {
        throw makeStorageError(404, 'OpenList 远端产物不存在');
      }
      if (!metaRes.ok || metaJson?.code !== 200) {
        throw makeStorageError(
          502,
          `OpenList 读取元数据失败：${metaJson?.message || `HTTP ${metaRes.status}`}`
        );
      }
      const rawUrl = String(metaJson?.data?.raw_url || '').trim();
      const downloadUrl = rawUrl || `${baseUrl}/d${encodeURI(fullRemotePath)}`;
      const needsAuth = !rawUrl || downloadUrl.startsWith(baseUrl);
      const dlRes = await fetch(downloadUrl, {
        method: 'GET',
        headers: needsAuth ? buildAuthHeaders(token) : {},
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (dlRes.status === 404) {
        throw makeStorageError(404, 'OpenList 远端产物不存在');
      }
      if (!dlRes.ok) {
        throw makeStorageError(502, `OpenList 下载失败（HTTP ${dlRes.status}）`);
      }
      return Buffer.from(await dlRes.arrayBuffer());
    },
    async deleteObject({ storagePath }) {
      const fullRemotePath = buildRemotePath(storagePath);
      const parentDir = path.posix.dirname(fullRemotePath);
      const fileName = path.posix.basename(fullRemotePath);
      const token = await getAuthToken();
      const res = await fetch(`${baseUrl}/api/fs/remove`, {
        method: 'POST',
        headers: buildAuthHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ dir: parentDir, names: [fileName] }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const json = await safeReadJson(res);
      if (res.ok && json?.code === 200) {
        return { deleted: true };
      }
      if (res.status === 404 || /not found|no such|不存在/i.test(String(json?.message || ''))) {
        return { deleted: false };
      }
      throw makeStorageError(
        502,
        `OpenList 删除失败：${json?.message || `HTTP ${res.status}`}`
      );
    },
    async testConnection() {
      const start = Date.now();
      let token = '';
      try {
        token = await getAuthToken({ forceRefresh: true });
      } catch (err) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          statusCode: err?.statusCode || 401,
          message: String(err?.message || 'OpenList 鉴权失败'),
        };
      }
      const probe = async () => {
        const res = await fetch(`${baseUrl}/api/fs/get`, {
          method: 'POST',
          headers: buildAuthHeaders(token, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ path: rootPath }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const json = await safeReadJson(res);
        return { res, json };
      };

      const first = await probe();
      const firstCode = Number(first.json?.code ?? first.res.status);
      if (first.res.status === 401 || first.res.status === 403 || firstCode === 401 || firstCode === 403) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          statusCode: firstCode,
          message: `OpenList 鉴权失败：${first.json?.message || `HTTP ${first.res.status}`}`,
        };
      }
      if (first.res.ok && firstCode === 200) {
        return {
          ok: true,
          latencyMs: Date.now() - start,
          statusCode: 200,
          message: 'OpenList 连接正常，目录可读写',
        };
      }

      // Directory may not exist yet; attempt to create rootPath and re-check
      if (rootPath !== '/') {
        await fetch(`${baseUrl}/api/fs/mkdir`, {
          method: 'POST',
          headers: buildAuthHeaders(token, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ path: rootPath }),
          signal: AbortSignal.timeout(timeoutMs),
        }).catch(() => {});
        const second = await probe();
        const secondCode = Number(second.json?.code ?? second.res.status);
        if (second.res.ok && secondCode === 200) {
          return {
            ok: true,
            latencyMs: Date.now() - start,
            statusCode: 200,
            message: 'OpenList 连接正常，目录可读写',
          };
        }
        return {
          ok: false,
          latencyMs: Date.now() - start,
          statusCode: secondCode,
          message: `OpenList 目录检查失败：${second.json?.message || `HTTP ${second.res.status}`}`,
        };
      }

      return {
        ok: false,
        latencyMs: Date.now() - start,
        statusCode: firstCode,
        message: `OpenList 响应异常：${first.json?.message || `HTTP ${first.res.status}`}`,
      };
    },
  };
}

// =============================================================================
// Protocol 6: SMB 2/3 Native Adapter (via smbclient + 0600 temp auth file)
// =============================================================================

const SMB_HOST_RE = /^[a-zA-Z0-9._:-]{1,128}$/;
const SMB_SHARE_RE = /^[a-zA-Z0-9._\-\u4e00-\u9fa5 ]{1,80}$/;
const SMB_DOMAIN_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const SMB_UNSAFE_PATH_RE = /["';`\r\n\0\x01-\x1f\x7f]/;
const SMB_MISSING_BINARY_MSG = '当前运行环境未安装 smbclient（部署到 Docker 镜像后原生支持 SMB 2/3）';

function sanitizeSmbPath(rawPath, { allowEmpty = false, label = 'SMB 路径' } = {}) {
  const raw = String(rawPath ?? '').trim();
  if (!raw) {
    if (allowEmpty) return '';
    throw makeStorageError(400, `${label}不能为空`);
  }
  if (SMB_UNSAFE_PATH_RE.test(raw)) {
    throw makeStorageError(400, `${label}包含非法字符`);
  }
  const normalized = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized) {
    if (allowEmpty) return '';
    throw makeStorageError(400, `${label}不能为空`);
  }
  const parts = normalized.split('/').filter(Boolean);
  if (parts.some((seg) => seg === '..' || seg === '.')) {
    throw makeStorageError(400, `${label}包含非法路径穿越片段`);
  }
  return parts.join('/');
}

function sanitizeSmbCredLine(value, label) {
  const str = String(value ?? '');
  if (/[\r\n\0]/.test(str)) {
    throw makeStorageError(400, `SMB ${label} 包含非法换行或空字符`);
  }
  return str;
}

function extractSmbErrorSummary(err) {
  const combined = [err?.stderr, err?.stdout, err?.message]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .join(' | ');
  if (/NT_STATUS_LOGON_FAILURE|NT_STATUS_ACCESS_DENIED/i.test(combined)) {
    return '认证或访问权限被拒绝（请检查账号、密码或共享权限）';
  }
  if (/NT_STATUS_BAD_NETWORK_NAME/i.test(combined)) {
    return '共享名不存在或不可访问';
  }
  if (/NT_STATUS_HOST_UNREACHABLE|NT_STATUS_CONNECTION_REFUSED|NT_STATUS_IO_TIMEOUT/i.test(combined)) {
    return '无法连接到 SMB 主机或端口超时';
  }
  return combined.slice(0, 220) || '未知 SMB 错误';
}

function createSmbAdapter(config = {}) {
  const host = String(config.host || '').trim();
  if (!host || host.startsWith('-') || !SMB_HOST_RE.test(host)) {
    throw makeStorageError(400, 'SMB host 无效，仅允许合法主机名或 IP 地址');
  }
  const share = String(config.share || '').trim();
  if (!share || share === '.' || share.includes('..') || !SMB_SHARE_RE.test(share)) {
    throw makeStorageError(400, 'SMB share 共享名无效，不可包含斜杠或特殊符号');
  }
  let port = 445;
  if (config.port !== undefined && config.port !== null && String(config.port).trim() !== '') {
    const parsedPort = Number.parseInt(String(config.port).trim(), 10);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      throw makeStorageError(400, 'SMB port 必须为 1-65535 之间的整数');
    }
    port = parsedPort;
  }
  const rootPath = sanitizeSmbPath(config.rootPath || '', {
    allowEmpty: true,
    label: 'SMB rootPath',
  });
  const username = sanitizeSmbCredLine(String(config.username || '').trim(), 'username');
  const password = sanitizeSmbCredLine(String(config.password ?? ''), 'password');
  const domain = sanitizeSmbCredLine(String(config.domain || '').trim(), 'domain');
  if (domain && !SMB_DOMAIN_RE.test(domain)) {
    throw makeStorageError(400, 'SMB domain 格式无效');
  }
  const timeoutMs = Number(config.timeoutMs) > 1000 ? Number(config.timeoutMs) : 30000;
  const shareUnc = `//${host}/${share}`;

  const buildRemotePath = (relPath) => {
    const cleanRel = sanitizeSmbPath(relPath, { allowEmpty: false, label: 'SMB 产物路径' });
    return rootPath ? `${rootPath}/${cleanRel}` : cleanRel;
  };

  async function runSmbCommand(cmdString) {
    const authFile = path.join(
      os.tmpdir(),
      `kuro-smb-auth-${crypto.randomBytes(8).toString('hex')}.cred`
    );
    const credLines = [`username=${username}`, `password=${password}`];
    if (domain) credLines.push(`domain=${domain}`);
    await fs.writeFile(authFile, `${credLines.join('\n')}\n`, { mode: 0o600 });
    await fs.chmod(authFile, 0o600).catch(() => {});

    try {
      return await execFileAsync(
        'smbclient',
        [shareUnc, '-p', String(port), '-m', 'SMB3', '-A', authFile, '-c', cmdString],
        {
          timeout: timeoutMs,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
        }
      );
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw makeStorageError(503, SMB_MISSING_BINARY_MSG);
      }
      throw err;
    } finally {
      await fs.unlink(authFile).catch(() => {});
    }
  }

  return {
    protocol: 'smb',
    async putObject({ storagePath, buffer }) {
      const remotePath = buildRemotePath(storagePath);
      const tmpFile = path.join(
        os.tmpdir(),
        `kuro-smb-put-${crypto.randomBytes(8).toString('hex')}.bin`
      );
      await fs.writeFile(tmpFile, buffer, { mode: 0o600 });
      try {
        const parts = remotePath.split('/').filter(Boolean);
        const cmds = [];
        let cur = '';
        for (let i = 0; i < parts.length - 1; i++) {
          cur = cur ? `${cur}/${parts[i]}` : parts[i];
          cmds.push(`mkdir "${cur}"`);
        }
        const safeTmp = tmpFile.replace(/\\/g, '/');
        cmds.push(`put "${safeTmp}" "${remotePath}"`);
        await runSmbCommand(cmds.join('; '));
        return {
          storagePath,
          absolutePath: `smb://${host}:${port}/${share}/${remotePath}`,
          sizeBytes: buffer.length,
        };
      } catch (err) {
        if (err?.statusCode === 503) throw err;
        throw makeStorageError(502, `SMB 上传失败：${extractSmbErrorSummary(err)}`);
      } finally {
        await fs.unlink(tmpFile).catch(() => {});
      }
    },
    async getObject({ storagePath }) {
      const remotePath = buildRemotePath(storagePath);
      const tmpFile = path.join(
        os.tmpdir(),
        `kuro-smb-get-${crypto.randomBytes(8).toString('hex')}.bin`
      );
      try {
        const safeTmp = tmpFile.replace(/\\/g, '/');
        await runSmbCommand(`get "${remotePath}" "${safeTmp}"`);
        return await fs.readFile(tmpFile);
      } catch (err) {
        if (err?.statusCode === 503) throw err;
        const combined = `${err?.stderr || ''} ${err?.stdout || ''} ${err?.message || ''}`;
        if (/NT_STATUS_OBJECT_NAME_NOT_FOUND|NT_STATUS_NO_SUCH_FILE/i.test(combined)) {
          throw makeStorageError(404, 'SMB 远端产物不存在');
        }
        throw makeStorageError(502, `SMB 读取失败：${extractSmbErrorSummary(err)}`);
      } finally {
        await fs.unlink(tmpFile).catch(() => {});
      }
    },
    async deleteObject({ storagePath }) {
      const remotePath = buildRemotePath(storagePath);
      try {
        await runSmbCommand(`del "${remotePath}"`);
        return { deleted: true };
      } catch (err) {
        if (err?.statusCode === 503) throw err;
        const combined = `${err?.stderr || ''} ${err?.stdout || ''} ${err?.message || ''}`;
        if (/NT_STATUS_OBJECT_NAME_NOT_FOUND|NT_STATUS_NO_SUCH_FILE/i.test(combined)) {
          return { deleted: false };
        }
        throw makeStorageError(502, `SMB 删除失败：${extractSmbErrorSummary(err)}`);
      }
    },
    async testConnection() {
      const start = Date.now();
      try {
        let cmd = 'ls';
        if (rootPath) {
          const parts = rootPath.split('/').filter(Boolean);
          const cmds = [];
          let cur = '';
          for (const seg of parts) {
            cur = cur ? `${cur}/${seg}` : seg;
            cmds.push(`mkdir "${cur}"`);
          }
          cmds.push(`ls "${rootPath}"`);
          cmd = cmds.join('; ');
        }
        await runSmbCommand(cmd);
        return {
          ok: true,
          latencyMs: Date.now() - start,
          message: 'SMB 共享连接成功',
        };
      } catch (err) {
        const latencyMs = Date.now() - start;
        if (err?.statusCode === 503) {
          return { ok: false, latencyMs, message: err.message };
        }
        return {
          ok: false,
          latencyMs,
          message: `SMB 连接失败：${extractSmbErrorSummary(err)}`,
        };
      }
    },
  };
}

// =============================================================================
// Adapter Factory
// =============================================================================

function attachAdapterAliases(adapter) {
  return {
    ...adapter,
    test() {
      return adapter.testConnection();
    },
    put(storagePathOrOpts, buffer, opts = {}) {
      if (
        storagePathOrOpts &&
        typeof storagePathOrOpts === 'object' &&
        !Buffer.isBuffer(storagePathOrOpts)
      ) {
        return adapter.putObject(storagePathOrOpts);
      }
      return adapter.putObject({
        storagePath: storagePathOrOpts,
        buffer,
        contentType: opts?.mimeType || opts?.contentType || 'application/octet-stream',
        id: opts?.id || '',
        filename: opts?.filename || '',
      });
    },
    get(storagePathOrOpts, opts = {}) {
      if (storagePathOrOpts && typeof storagePathOrOpts === 'object') {
        return adapter.getObject(storagePathOrOpts);
      }
      return adapter.getObject({ storagePath: storagePathOrOpts, ...(opts || {}) });
    },
    delete(storagePathOrOpts, opts = {}) {
      if (storagePathOrOpts && typeof storagePathOrOpts === 'object') {
        return adapter.deleteObject(storagePathOrOpts);
      }
      return adapter.deleteObject({ storagePath: storagePathOrOpts, ...(opts || {}) });
    },
  };
}

export function createStorageAdapter(target, { defaultRootDir } = {}) {
  const protocol = String(target?.protocol || 'local').trim().toLowerCase();
  const config =
    target?.config && typeof target.config === 'object'
      ? target.config
      : typeof target?.config_json === 'string'
        ? (() => {
            try {
              return JSON.parse(target.config_json);
            } catch {
              return {};
            }
          })()
        : {};

  if (protocol === 'local') return attachAdapterAliases(createLocalAdapter(config, { defaultRootDir }));
  if (protocol === 'smb') return attachAdapterAliases(createSmbAdapter(config));
  if (protocol === 'webdav') return attachAdapterAliases(createWebdavAdapter(config));
  if (protocol === 'openlist') return attachAdapterAliases(createOpenListAdapter(config));
  if (protocol === 's3') return attachAdapterAliases(createS3Adapter(config));
  if (protocol === 'http') return attachAdapterAliases(createHttpAdapter(config));
  throw makeStorageError(400, `不支持的存储协议：${protocol}`);
}
