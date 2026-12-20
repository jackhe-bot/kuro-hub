import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hashPassword, verifyPassword } from '../auth.mjs';
import { generateId } from '../db.mjs';
import { enqueueProactiveEvent, getProactiveConfig } from '../lib/proactive-assistant.mjs';
import {
  API_CSP,
  SECURITY_HEADERS,
  readJsonBody,
  safeDecodeURIComponent,
  sendError,
  sendJson,
  sendText,
} from '../http-utils.mjs';

const LEDGER_PIN_SECURITY_KEY = 'ledger_pin_hash';
const UNLOCK_TTL_MS = 15 * 60 * 1000;
const PIN_RATE_LIMIT_MAX_ATTEMPTS = 10;
const PIN_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_ATTACHMENT_BYTES = 100 * 1024 * 1024;
const MAX_ATTACHMENT_JSON_BYTES = 8 * 1024 * 1024;

const KIND_LABELS = {
  lend: '借出',
  collect: '收回',
  borrow: '借入',
  repay: '偿还',
  gift_out: '随礼',
  gift_in: '收礼',
};

function formatCentsToYuan(cents) {
  const n = Math.trunc(Number(cents || 0));
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const yuan = Math.floor(abs / 100);
  const fen = String(abs % 100).padStart(2, '0');
  return `${sign}${yuan}.${fen}`;
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function validatePinFormat(rawPin) {
  if (typeof rawPin !== 'string') return false;
  if (rawPin.length < 4 || rawPin.length > 20) return false;
  if (/[\s\x00-\x1f\x7f]/.test(rawPin)) return false;
  return true;
}

function sanitizeFilename(rawName, fallbackExt, kind = 'image') {
  const base = path.basename(String(rawName || '').replace(/\\/g, '/')).replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, '_').trim();
  if (!base || base === '.' || base === '..') {
    return `${kind === 'video' ? 'video' : 'image'}.${fallbackExt}`;
  }
  return base.slice(0, 180);
}

function detectPersonalAttachmentImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    const err = new Error('上传图片内容不能为空');
    err.statusCode = 400;
    throw err;
  }
  if (buf.length > MAX_ATTACHMENT_BYTES) {
    const err = new Error('图片大小超过 5 MiB 上限');
    err.statusCode = 413;
    throw err;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { kind: 'image', mimeType: 'image/png', ext: 'png' };
  }

  // JPEG: FF D8 FF
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { kind: 'image', mimeType: 'image/jpeg', ext: 'jpg' };
  }

  // GIF: GIF87a / GIF89a
  if (
    buf.length >= 6 &&
    (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a')
  ) {
    return { kind: 'image', mimeType: 'image/gif', ext: 'gif' };
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { kind: 'image', mimeType: 'image/webp', ext: 'webp' };
  }

  const err = new Error('仅支持 PNG、JPEG、WebP 或 GIF 图片格式');
  err.statusCode = 400;
  throw err;
}

function detectPersonalAttachmentMedia(buf, rawFilename = '', { allowVideo = true } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    const err = new Error('上传文件内容不能为空');
    err.statusCode = 400;
    throw err;
  }

  // 1) Check image magic bytes first (still enforces 5 MiB image cap)
  const isPng =
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a;
  const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isGif =
    buf.length >= 6 &&
    (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a');
  const isWebp =
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP';

  if (isPng || isJpeg || isGif || isWebp) {
    if (buf.length > MAX_ATTACHMENT_BYTES) {
      const err = new Error('图片大小超过 5 MiB 上限');
      err.statusCode = 413;
      throw err;
    }
    if (isPng) return { kind: 'image', mimeType: 'image/png', ext: 'png' };
    if (isJpeg) return { kind: 'image', mimeType: 'image/jpeg', ext: 'jpg' };
    if (isGif) return { kind: 'image', mimeType: 'image/gif', ext: 'gif' };
    return { kind: 'image', mimeType: 'image/webp', ext: 'webp' };
  }

  // 2) Check real video container magic bytes (up to 100 MB)
  if (allowVideo) {
    // MP4 / QuickTime MOV: offset 4..8 === 'ftyp'
    if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
      if (buf.length > MAX_VIDEO_ATTACHMENT_BYTES) {
        const err = new Error('视频大小超过 100 MB 上限');
        err.statusCode = 413;
        throw err;
      }
      const brand = buf.subarray(8, 12).toString('ascii');
      if (brand === 'qt  ') {
        return { kind: 'video', mimeType: 'video/quicktime', ext: 'mov' };
      }
      return { kind: 'video', mimeType: 'video/mp4', ext: 'mp4' };
    }

    // WebM (EBML): 1A 45 DF A3
    if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
      if (buf.length > MAX_VIDEO_ATTACHMENT_BYTES) {
        const err = new Error('视频大小超过 100 MB 上限');
        err.statusCode = 413;
        throw err;
      }
      return { kind: 'video', mimeType: 'video/webm', ext: 'webm' };
    }

    // OGG Video: 'OggS' (4F 67 67 53)
    if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'OggS') {
      if (buf.length > MAX_VIDEO_ATTACHMENT_BYTES) {
        const err = new Error('视频大小超过 100 MB 上限');
        err.statusCode = 413;
        throw err;
      }
      return { kind: 'video', mimeType: 'video/ogg', ext: 'ogv' };
    }
  }

  const err = new Error(
    allowVideo
      ? '仅支持 PNG、JPEG、WebP、GIF 图片或 MP4、MOV、WebM、OGG 视频格式'
      : '仅支持 PNG、JPEG、WebP 或 GIF 图片格式'
  );
  err.statusCode = 400;
  throw err;
}

function parseSingleByteRange(rangeHeader, totalSize) {
  const raw = String(rangeHeader || '').trim();
  if (!raw) return null;
  if (!/^bytes=/i.test(raw) || raw.includes(',')) {
    return { unsatisfiable: true };
  }
  const spec = raw.slice(6).trim();
  const match = spec.match(/^(\d*)-(\d*)$/);
  if (!match || (match[1] === '' && match[2] === '') || totalSize <= 0) {
    return { unsatisfiable: true };
  }
  let start;
  let end;
  if (match[1] === '') {
    // Suffix byte range: bytes=-N
    const suffixLen = Number.parseInt(match[2], 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
      return { unsatisfiable: true };
    }
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(match[1], 10);
    end = match[2] === '' ? totalSize - 1 : Number.parseInt(match[2], 10);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || end < start) {
      return { unsatisfiable: true };
    }
    end = Math.min(end, totalSize - 1);
  }
  return { unsatisfiable: false, start, end };
}

function decodeAttachmentBase64(dataBase64) {
  let raw = String(dataBase64 ?? '').trim();
  if (!raw) {
    const err = new Error('缺少图片 Base64 数据');
    err.statusCode = 400;
    throw err;
  }
  const dataUriMatch = raw.match(/^data:([^;]+);base64,([\s\S]+)$/i);
  if (dataUriMatch) {
    raw = dataUriMatch[2];
  }
  const cleaned = raw.replace(/\s+/g, '');
  if (!cleaned || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
    const err = new Error('图片 Base64 编码格式无效');
    err.statusCode = 400;
    throw err;
  }
  const buf = Buffer.from(cleaned, 'base64');
  const detected = detectPersonalAttachmentImage(buf);
  return { buffer: buf, ...detected };
}

function readRawBody(req, maxBytes = MAX_ATTACHMENT_BYTES + 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('上传内容超过大小上限');
        err.statusCode = 413;
        fail(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', fail);
  });
}

function parseMultipartAttachment(rawBuf, contentType) {
  const bMatch = String(contentType || '').match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  const boundary = bMatch ? (bMatch[1] || bMatch[2] || '').trim() : '';
  if (!boundary) {
    const err = new Error('multipart/form-data 缺少 boundary');
    err.statusCode = 400;
    throw err;
  }
  const delim = Buffer.from(`--${boundary}`);
  const fields = {};
  let filePart = null;

  let pos = rawBuf.indexOf(delim);
  while (pos !== -1) {
    pos += delim.length;
    if (rawBuf[pos] === 0x2d && rawBuf[pos + 1] === 0x2d) break; // closing --
    if (rawBuf[pos] === 0x0d && rawBuf[pos + 1] === 0x0a) pos += 2;
    else if (rawBuf[pos] === 0x0a) pos += 1;

    const nextPos = rawBuf.indexOf(delim, pos);
    if (nextPos === -1) break;

    let partEnd = nextPos;
    if (partEnd >= 2 && rawBuf[partEnd - 2] === 0x0d && rawBuf[partEnd - 1] === 0x0a) partEnd -= 2;
    else if (partEnd >= 1 && rawBuf[partEnd - 1] === 0x0a) partEnd -= 1;

    const partBuf = rawBuf.subarray(pos, partEnd);
    let headerEnd = partBuf.indexOf(Buffer.from('\r\n\r\n'));
    let sepLen = 4;
    if (headerEnd === -1) {
      headerEnd = partBuf.indexOf(Buffer.from('\n\n'));
      sepLen = 2;
    }
    if (headerEnd !== -1) {
      const headerText = partBuf.subarray(0, headerEnd).toString('utf8');
      const bodyBuf = partBuf.subarray(headerEnd + sepLen);
      const dispLine = headerText
        .split(/\r?\n/)
        .find((l) => /^content-disposition\s*:/i.test(l));
      if (dispLine) {
        const nameMatch = dispLine.match(/\bname="([^"]+)"/i);
        const fnStarMatch = dispLine.match(/\bfilename\*=(?:UTF-8''|utf-8'')([^;\r\n]+)/i);
        const fnMatch = dispLine.match(/\bfilename="([^"]*)"/i);
        const name = nameMatch ? nameMatch[1] : '';
        if (fnStarMatch || fnMatch) {
          let filename = fnStarMatch ? safeDecodeURIComponent(fnStarMatch[1]) : fnMatch[1];
          filePart = { name, filename, buffer: bodyBuf };
        } else if (name) {
          fields[name] = bodyBuf.toString('utf8').trim();
        }
      }
    }
    pos = nextPos;
  }

  if (!filePart || !filePart.buffer || filePart.buffer.length === 0) {
    const err = new Error('上传文件内容不能为空');
    err.statusCode = 400;
    throw err;
  }
  return { fields, file: filePart };
}

function getAttachmentsRoot(config) {
  const dir = path.join(config.dataDir, 'personal-attachments');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function createPersonalLockManager(db) {
  const unlockMap = new Map(); // sessionKey -> expiresAtMs
  const failureBuckets = new Map(); // sessionKey -> number[] (timestamps)

  function sessionKeyFor(user) {
    if (!user) return '';
    return String(user.sessionToken || user.id || '');
  }

  function isPinConfigured() {
    return Boolean(db.getPersonalSecurity(LEDGER_PIN_SECURITY_KEY));
  }

  function _pruneFailures(key, now) {
    const list = failureBuckets.get(key) || [];
    const fresh = list.filter((ts) => now - ts < PIN_RATE_LIMIT_WINDOW_MS);
    if (fresh.length === 0) {
      failureBuckets.delete(key);
    } else {
      failureBuckets.set(key, fresh);
    }
    return fresh;
  }

  function checkPinRateLimit(user) {
    const key = sessionKeyFor(user);
    const now = Date.now();
    const list = _pruneFailures(key, now);
    if (list.length >= PIN_RATE_LIMIT_MAX_ATTEMPTS) {
      const oldest = list[0];
      const retryAfterSec = Math.max(1, Math.ceil((PIN_RATE_LIMIT_WINDOW_MS - (now - oldest)) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec };
    }
    return { allowed: true, remaining: PIN_RATE_LIMIT_MAX_ATTEMPTS - list.length, retryAfterSec: 0 };
  }

  function recordPinFailure(user) {
    const key = sessionKeyFor(user);
    if (!key) return 0;
    const now = Date.now();
    const list = _pruneFailures(key, now);
    list.push(now);
    failureBuckets.set(key, list);
    return Math.max(0, PIN_RATE_LIMIT_MAX_ATTEMPTS - list.length);
  }

  function resetPinFailures(user) {
    const key = sessionKeyFor(user);
    if (key) failureBuckets.delete(key);
  }

  function getLockStatus(user) {
    const pinConfigured = isPinConfigured();
    const key = sessionKeyFor(user);
    if (!key) {
      return { pinConfigured, unlocked: false, expiresAt: null };
    }
    const exp = unlockMap.get(key);
    if (!exp || exp <= Date.now()) {
      unlockMap.delete(key);
      return { pinConfigured, unlocked: false, expiresAt: null };
    }
    return {
      pinConfigured,
      unlocked: true,
      expiresAt: new Date(exp).toISOString(),
    };
  }

  let unlockTtlMs = UNLOCK_TTL_MS;

  function setAutoLockMinutes(minutes) {
    const n = Number(minutes);
    if (!Number.isFinite(n)) return;
    const clamped = Math.min(240, Math.max(1, Math.round(n)));
    unlockTtlMs = clamped * 60 * 1000;
  }

  function touchUnlocked(user) {
    const pinConfigured = isPinConfigured();
    const key = sessionKeyFor(user);
    if (!key) {
      return { pinConfigured, unlocked: false, expiresAt: null };
    }
    const now = Date.now();
    const exp = unlockMap.get(key);
    if (!exp || exp <= now) {
      unlockMap.delete(key);
      return { pinConfigured, unlocked: false, expiresAt: null };
    }
    const nextExp = now + unlockTtlMs;
    unlockMap.set(key, nextExp);
    return {
      pinConfigured,
      unlocked: true,
      expiresAt: new Date(nextExp).toISOString(),
    };
  }

  function unlockSession(user) {
    const key = sessionKeyFor(user);
    const nextExp = Date.now() + unlockTtlMs;
    if (key) {
      unlockMap.set(key, nextExp);
      failureBuckets.delete(key);
    }
    return {
      pinConfigured: isPinConfigured(),
      unlocked: true,
      expiresAt: new Date(nextExp).toISOString(),
    };
  }

  function lockSession(user) {
    const key = sessionKeyFor(user);
    if (key) unlockMap.delete(key);
  }

  function lockAllExcept(user) {
    const keepKey = sessionKeyFor(user);
    for (const k of unlockMap.keys()) {
      if (k !== keepKey) unlockMap.delete(k);
    }
  }

  function clearSession(user) {
    const key = sessionKeyFor(user);
    if (key) {
      unlockMap.delete(key);
      failureBuckets.delete(key);
    }
  }

  return {
    isPinConfigured,
    getLockStatus,
    touchUnlocked,
    unlockSession,
    lockSession,
    lockAllExcept,
    clearSession,
    checkPinRateLimit,
    recordPinFailure,
    resetPinFailures,
    setAutoLockMinutes,
  };
}

function requireLedgerUnlocked(ctx) {
  const { res, user, personalLock } = ctx;
  const status = personalLock.touchUnlocked(user);
  if (!status.unlocked) {
    sendJson(res, 423, {
      ok: false,
      locked: true,
      pinConfigured: status.pinConfigured,
      error: '往来账已锁定，请输入二级密码解锁',
    });
    return false;
  }
  return true;
}

function renderNotesMarkdown(notes) {
  const lines = [
    '# 个人随手记导出',
    '',
    `> 导出时间：${new Date().toISOString()}  |  记录数：${notes.length}`,
    '',
  ];
  for (const n of notes) {
    const heading = n.title ? n.title : n.occurredAt.slice(0, 16).replace('T', ' ');
    lines.push(`## ${heading}`);
    const meta = [`时间：${n.occurredAt}`];
    if (n.location) meta.push(`地点：${n.location}`);
    if (n.archived) meta.push(`已归档（${n.archivedAt}）`);
    lines.push(`- ${meta.join(' · ')}`);
    lines.push('');
    if (n.body) {
      lines.push(n.body);
      lines.push('');
    }
    if (Array.isArray(n.images) && n.images.length > 0) {
      lines.push('**附带图片：**');
      for (const img of n.images) {
        lines.push(`- ${img}`);
      }
      lines.push('');
    }
    lines.push('---');
    lines.push('');
  }
  return lines.join('\n');
}

function renderLedgerCsv(overview) {
  const groupNameMap = new Map((overview.groups || []).map((g) => [g.id, g.name]));
  const header = ['日期', '联系人', '类型', '自定义分类', '金额(元)', '渠道', '分组', '备注', '创建时间'];
  const rows = [header.map(escapeCsvCell).join(',')];

  for (const e of overview.entries || []) {
    const kindLabel = KIND_LABELS[e.kind] || e.kind;
    const groupName = e.groupId ? groupNameMap.get(e.groupId) || e.groupId : '';
    rows.push(
      [
        e.date,
        e.person,
        kindLabel,
        e.categoryName || '',
        formatCentsToYuan(e.amount),
        e.channel || '其他',
        groupName,
        e.note || '',
        e.createdAt || '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

export async function handlePersonalRoutes(ctx) {
  const { req, res, pathname, url, config, db, user, personalLock } = ctx;
  const method = req.method;
  if (!user) return false;

  // ==================== 1. Secondary PIN Lock ====================

  if (method === 'GET' && pathname === '/api/personal/ledger/lock-status') {
    return sendJson(res, 200, personalLock.getLockStatus(user));
  }

  if (method === 'POST' && pathname === '/api/personal/ledger/pin') {
    const body = await readJsonBody(req);
    const newPin = body.pin !== undefined ? body.pin : body.newPin;
    if (!validatePinFormat(newPin)) {
      return sendError(res, 400, '二级密码须为 4–20 位非空白字符');
    }

    const existingHash = db.getPersonalSecurity(LEDGER_PIN_SECURITY_KEY);
    if (existingHash) {
      const rate = personalLock.checkPinRateLimit(user);
      if (!rate.allowed) {
        return sendJson(
          res,
          429,
          {
            ok: false,
            error: '二级密码错误次数过多，请 10 分钟后再试',
            retryAfterSec: rate.retryAfterSec,
          },
          { 'Retry-After': String(rate.retryAfterSec) }
        );
      }

      const currentPin = typeof body.currentPin === 'string' ? body.currentPin : '';
      if (!currentPin || !verifyPassword(currentPin, existingHash)) {
        const remainingAttempts = personalLock.recordPinFailure(user);
        db.addAudit({
          actor: user.username,
          module: 'personal',
          action: 'change_pin_failed',
          target: 'ledger_pin',
          detail: 'Current secondary PIN verification failed',
          status: 'error',
        });
        return sendError(res, 403, '原二级密码不正确', { remainingAttempts });
      }
      personalLock.resetPinFailures(user);
    }

    db.setPersonalSecurity(LEDGER_PIN_SECURITY_KEY, hashPassword(newPin));
    personalLock.lockAllExcept(user);
    const unlocked = personalLock.unlockSession(user);

    db.addAudit({
      actor: user.username,
      module: 'personal',
      action: existingHash ? 'change_pin' : 'setup_pin',
      target: 'ledger_pin',
      detail: existingHash ? 'Updated secondary ledger PIN' : 'Configured initial secondary ledger PIN',
      status: 'ok',
    });

    return sendJson(res, 200, {
      ok: true,
      pinConfigured: true,
      unlocked: unlocked.unlocked,
      expiresAt: unlocked.expiresAt,
    });
  }

  if (method === 'POST' && pathname === '/api/personal/ledger/unlock') {
    const existingHash = db.getPersonalSecurity(LEDGER_PIN_SECURITY_KEY);
    if (!existingHash) {
      return sendError(res, 400, '尚未设置往来账二级密码，请先设置', { pinConfigured: false });
    }

    const rate = personalLock.checkPinRateLimit(user);
    if (!rate.allowed) {
      db.addAudit({
        actor: user.username,
        module: 'personal',
        action: 'unlock_rate_limited',
        target: 'ledger_pin',
        detail: `Secondary PIN unlock rate-limited (retryAfterSec=${rate.retryAfterSec})`,
        status: 'error',
      });
      return sendJson(
        res,
        429,
        {
          ok: false,
          error: '二级密码连续错误次数过多，请 10 分钟后再试',
          retryAfterSec: rate.retryAfterSec,
        },
        { 'Retry-After': String(rate.retryAfterSec) }
      );
    }

    const body = await readJsonBody(req);
    const pin = typeof body.pin === 'string' ? body.pin : '';
    if (!pin || !verifyPassword(pin, existingHash)) {
      const remainingAttempts = personalLock.recordPinFailure(user);
      db.addAudit({
        actor: user.username,
        module: 'personal',
        action: 'unlock_failed',
        target: 'ledger_pin',
        detail: `Secondary PIN verification failed (remaining=${remainingAttempts})`,
        status: 'error',
      });
      return sendError(res, 403, '二级密码错误', { remainingAttempts });
    }

    const unlocked = personalLock.unlockSession(user);
    db.addAudit({
      actor: user.username,
      module: 'personal',
      action: 'unlock_ledger',
      target: 'ledger_pin',
      detail: 'Unlocked personal ledger session',
      status: 'ok',
    });

    return sendJson(res, 200, {
      ok: true,
      unlocked: true,
      expiresAt: unlocked.expiresAt,
    });
  }

  if (method === 'POST' && pathname === '/api/personal/ledger/lock') {
    personalLock.lockSession(user);
    return sendJson(res, 200, {
      ok: true,
      unlocked: false,
      expiresAt: null,
    });
  }

  // ==================== 2. Notes (No secondary PIN required) ====================

  if (method === 'GET' && pathname === '/api/personal/notes/export') {
    const format = String(url.searchParams.get('format') || 'json').trim().toLowerCase();
    if (format !== 'md' && format !== 'json') {
      return sendError(res, 400, 'format 必须为 md 或 json');
    }
    const notes = db.listAllPersonalNotesForExport();
    if (format === 'md') {
      const md = renderNotesMarkdown(notes);
      return sendText(res, 200, md, 'text/markdown; charset=utf-8', {
        'Content-Disposition': 'attachment; filename="personal-notes.md"',
        'Cache-Control': 'no-store',
      });
    }
    return sendJson(
      res,
      200,
      {
        exportedAt: new Date().toISOString(),
        total: notes.length,
        notes,
      },
      {
        'Content-Disposition': 'attachment; filename="personal-notes.json"',
      }
    );
  }

  if (method === 'GET' && pathname === '/api/personal/notes') {
    const data = db.listPersonalNotes({
      q: url.searchParams.get('q') || '',
      status: url.searchParams.get('status') || 'active',
      month: url.searchParams.get('month') || '',
      date: url.searchParams.get('date') || '',
      limit: url.searchParams.get('limit') || '100',
      offset: url.searchParams.get('offset') || '0',
    });
    return sendJson(res, 200, data);
  }

  if (method === 'POST' && pathname === '/api/personal/notes') {
    const body = await readJsonBody(req);
    const note = db.createPersonalNote(body);
    try {
      const noteText = String(note?.content || '');
      enqueueProactiveEvent(db, {
        source: 'notes',
        entityId: String(note?.id || ''),
        title: String(note?.title || '新随手记'),
        summary: noteText.replace(/\s+/g, ' ').trim().slice(0, 260),
        rawText: noteText,
        tags: Array.isArray(note?.tags) ? note.tags : [],
        dedupeKey: `note:${note?.id || ''}`,
      }).catch(() => {});
    } catch {
      // non-blocking proactive hook
    }
    return sendJson(res, 201, { ok: true, note });
  }

  const noteActionMatch = pathname.match(/^\/api\/personal\/notes\/([^/]+)\/(archive|restore)$/);
  if (noteActionMatch) {
    if (method !== 'POST') return sendError(res, 405, 'Method not allowed');
    const noteId = safeDecodeURIComponent(noteActionMatch[1]).trim();
    const action = noteActionMatch[2];
    const note = action === 'archive' ? db.archivePersonalNote(noteId) : db.restorePersonalNote(noteId);
    if (!note) return sendError(res, 404, '随手记不存在');
    return sendJson(res, 200, { ok: true, note });
  }

  const noteIdMatch = pathname.match(/^\/api\/personal\/notes\/([^/]+)$/);
  if (noteIdMatch) {
    const noteId = safeDecodeURIComponent(noteIdMatch[1]).trim();
    if (method === 'PUT') {
      const body = await readJsonBody(req);
      const note = db.updatePersonalNote(noteId, body);
      if (!note) return sendError(res, 404, '随手记不存在');
      return sendJson(res, 200, { ok: true, note });
    }
    if (method === 'DELETE') {
      const forceRaw = String(url.searchParams.get('force') || '').trim().toLowerCase();
      const force = forceRaw === '1' || forceRaw === 'true';
      const deleted = db.deletePersonalNote(noteId, { force });
      if (!deleted) return sendError(res, 404, '随手记不存在');
      return sendJson(res, 200, { ok: true, deleted: true, id: noteId });
    }
    return sendError(res, 405, 'Method not allowed');
  }

  // ==================== 3. Attachments ====================

  if (method === 'POST' && pathname === '/api/personal/attachments') {
    const contentType = String(req.headers['content-type'] || '');
    let mod = '';
    let rawFilename = '';
    let buffer;
    let mimeType;
    let ext;
    let mediaKind = 'image';

    if (/^multipart\/form-data\b/i.test(contentType)) {
      const rawBuf = await readRawBody(req, MAX_VIDEO_ATTACHMENT_BYTES + 1024 * 1024);
      const { fields, file } = parseMultipartAttachment(rawBuf, contentType);
      mod = String(fields.module || url.searchParams.get('module') || '').trim();
      if (mod !== 'notes' && mod !== 'ledger') {
        return sendError(res, 400, 'module 必须为 notes 或 ledger');
      }
      if (mod === 'ledger' && !requireLedgerUnlocked(ctx)) {
        return true;
      }
      rawFilename = fields.filename || file.filename || '';
      const detected = detectPersonalAttachmentMedia(file.buffer, rawFilename, {
        allowVideo: mod === 'notes',
      });
      buffer = file.buffer;
      mimeType = detected.mimeType;
      ext = detected.ext;
      mediaKind = detected.kind || 'image';
    } else {
      const body = await readJsonBody(req, MAX_ATTACHMENT_JSON_BYTES);
      mod = String(body.module || '').trim();
      if (mod !== 'notes' && mod !== 'ledger') {
        return sendError(res, 400, 'module 必须为 notes 或 ledger');
      }
      if (mod === 'ledger' && !requireLedgerUnlocked(ctx)) {
        return true;
      }
      const decoded = decodeAttachmentBase64(body.dataBase64);
      buffer = decoded.buffer;
      mimeType = decoded.mimeType;
      ext = decoded.ext;
      mediaKind = decoded.kind || 'image';
      rawFilename = body.filename || '';
    }

    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const id = generateId('patt');
    const filename = sanitizeFilename(rawFilename, ext, mediaKind);

    const rootDir = getAttachmentsRoot(config);
    const modDir = path.join(rootDir, mod);
    fs.mkdirSync(modDir, { recursive: true });
    const fileNameOnDisk = `${id}.${ext}`;
    const fullPath = path.join(modDir, fileNameOnDisk);
    fs.writeFileSync(fullPath, buffer);

    const storageRelpath = `${mod}/${fileNameOnDisk}`;
    const attachment = db.createPersonalAttachment({
      id,
      module: mod,
      filename,
      mimeType,
      sizeBytes: buffer.length,
      sha256,
      storageRelpath,
    });
    return sendJson(res, 201, { ok: true, attachment });
  }

  const attMatch = pathname.match(/^\/api\/personal\/attachments\/([^/]+)$/);
  if (attMatch) {
    if (method !== 'GET' && method !== 'HEAD') {
      return sendError(res, 405, 'Method not allowed');
    }
    const attId = safeDecodeURIComponent(attMatch[1]).trim();
    const att = db.getPersonalAttachment(attId);
    if (!att) {
      return sendError(res, 404, '附件不存在');
    }
    if (att.module === 'ledger' && !requireLedgerUnlocked(ctx)) {
      return true;
    }

    const rootDir = path.resolve(getAttachmentsRoot(config));
    const safeRel = String(att.storageRelpath || '').replace(/^\/+/, '');
    if (!safeRel || safeRel.includes('..') || safeRel.includes('\0') || path.isAbsolute(safeRel)) {
      return sendError(res, 404, '附件文件不可用');
    }
    const targetPath = path.resolve(rootDir, safeRel);
    if (targetPath !== rootDir && !targetPath.startsWith(rootDir + path.sep)) {
      return sendError(res, 403, 'Forbidden attachment path');
    }
    if (!fs.existsSync(targetPath)) {
      return sendError(res, 404, '附件文件不存在');
    }

    let realRoot;
    let realTarget;
    try {
      realRoot = fs.realpathSync(rootDir);
      realTarget = fs.realpathSync(targetPath);
    } catch {
      return sendError(res, 404, '附件文件不存在');
    }
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
      return sendError(res, 403, 'Forbidden attachment path');
    }

    let stat;
    try {
      stat = fs.statSync(realTarget);
    } catch {
      return sendError(res, 404, '附件文件不存在');
    }
    const totalSize = stat.size;
    const etag = `"${String(att.sha256 || att.id).slice(0, 16)}"`;
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Security-Policy': API_CSP,
      'Content-Type': att.mimeType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=300',
      ETag: etag,
    };

    const rawRange = req.headers.range;
    if (!rawRange && req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return true;
    }

    if (rawRange) {
      const parsedRange = parseSingleByteRange(rawRange, totalSize);
      if (!parsedRange || parsedRange.unsatisfiable) {
        res.writeHead(416, {
          ...headers,
          'Content-Range': `bytes */${totalSize}`,
          'Content-Length': 0,
        });
        res.end();
        return true;
      }
      const { start, end } = parsedRange;
      const chunkLength = end - start + 1;
      res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Content-Length': chunkLength,
      });
      if (method === 'HEAD') {
        res.end();
        return true;
      }
      const stream = fs.createReadStream(realTarget, { start, end });
      stream.on('error', () => {
        if (!res.headersSent) {
          res.writeHead(500);
        }
        res.destroy();
      });
      res.on('close', () => {
        if (!stream.destroyed) stream.destroy();
      });
      stream.pipe(res);
      return true;
    }

    res.writeHead(200, { ...headers, 'Content-Length': totalSize });
    if (method === 'HEAD') {
      res.end();
      return true;
    }
    const stream = fs.createReadStream(realTarget);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500);
      }
      res.destroy();
    });
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.pipe(res);
    return true;
  }

  // ==================== 4. Ledger Data Routes (423 Protected) ====================

  if (pathname === '/api/personal/ledger' || pathname.startsWith('/api/personal/ledger/')) {
    if (!requireLedgerUnlocked(ctx)) {
      return true;
    }

    if (method === 'GET' && pathname === '/api/personal/ledger/overview') {
      const data = db.getPersonalLedgerOverview({
        q: url.searchParams.get('q') || '',
        person: url.searchParams.get('person') || '',
        kind: url.searchParams.get('kind') || '',
        groupId: url.searchParams.get('groupId') || '',
      });
      return sendJson(res, 200, data);
    }

    if (method === 'GET' && pathname === '/api/personal/ledger/export') {
      const format = String(url.searchParams.get('format') || 'json').trim().toLowerCase();
      if (format !== 'csv' && format !== 'json') {
        return sendError(res, 400, 'format 必须为 csv 或 json');
      }
      const overview = db.getPersonalLedgerOverview();
      if (format === 'csv') {
        const csv = renderLedgerCsv(overview);
        return sendText(res, 200, csv, 'text/csv; charset=utf-8', {
          'Content-Disposition': 'attachment; filename="personal-ledger.csv"',
          'Cache-Control': 'no-store',
        });
      }
      return sendJson(
        res,
        200,
        {
          exportedAt: new Date().toISOString(),
          ...overview,
        },
        {
          'Content-Disposition': 'attachment; filename="personal-ledger.json"',
        }
      );
    }

    // Entries
    if (method === 'POST' && pathname === '/api/personal/ledger/entries') {
      const body = await readJsonBody(req);
      const entry = db.createPersonalLedgerEntry(body);
      try {
        const proactiveCfg = getProactiveConfig(db);
        if (proactiveCfg?.enabled !== false && proactiveCfg?.sources?.ledger !== false) {
          const rawCents = Number(entry?.amount ?? entry?.amountCents ?? entry?.amount_cents ?? body?.amount ?? 0);
          const amountYuan = Number.isFinite(rawCents) ? Number((Math.abs(rawCents) / 100).toFixed(2)) : 0;
          const kindLabel = KIND_LABELS[entry?.kind] || String(entry?.kind || '记账');
          const counterparty = String(entry?.person || entry?.counterparty || entry?.categoryName || '').trim();
          const noteStr = String(entry?.note || '').trim();
          enqueueProactiveEvent(db, {
            source: 'ledger',
            entityId: String(entry?.id || ''),
            title: `${kindLabel}${counterparty ? ` · ${counterparty}` : ''} ¥${amountYuan.toFixed(2)}`,
            summary: `${kindLabel} ¥${amountYuan.toFixed(2)}${counterparty ? `（${counterparty}）` : ''}${noteStr ? `：${noteStr}` : ''}`.slice(0, 260),
            rawText: noteStr,
            amount: amountYuan,
            dedupeKey: `ledger:${entry?.id || ''}`,
          }).catch(() => {});
        }
      } catch {
        // non-blocking proactive hook
      }
      return sendJson(res, 201, { ok: true, entry });
    }

    const entryIdMatch = pathname.match(/^\/api\/personal\/ledger\/entries\/([^/]+)$/);
    if (entryIdMatch) {
      const entryId = safeDecodeURIComponent(entryIdMatch[1]).trim();
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const entry = db.updatePersonalLedgerEntry(entryId, body);
        if (!entry) return sendError(res, 404, '往来流水不存在');
        return sendJson(res, 200, { ok: true, entry });
      }
      if (method === 'DELETE') {
        const deleted = db.deletePersonalLedgerEntry(entryId);
        if (!deleted) return sendError(res, 404, '往来流水不存在');
        return sendJson(res, 200, { ok: true, deleted: true, id: entryId });
      }
      return sendError(res, 405, 'Method not allowed');
    }

    // Categories
    if (method === 'POST' && pathname === '/api/personal/ledger/categories') {
      const body = await readJsonBody(req);
      const category = db.createPersonalLedgerCategory(body);
      return sendJson(res, 201, { ok: true, category });
    }

    const catIdMatch = pathname.match(/^\/api\/personal\/ledger\/categories\/([^/]+)$/);
    if (catIdMatch) {
      const catId = safeDecodeURIComponent(catIdMatch[1]).trim();
      if (method === 'DELETE') {
        const deleted = db.deletePersonalLedgerCategory(catId);
        if (!deleted) return sendError(res, 404, '自定义类型不存在');
        return sendJson(res, 200, { ok: true, deleted: true, id: catId });
      }
      return sendError(res, 405, 'Method not allowed');
    }

    // Group payment
    const groupPayMatch = pathname.match(/^\/api\/personal\/ledger\/groups\/([^/]+)\/pay$/);
    if (groupPayMatch) {
      if (method !== 'POST') return sendError(res, 405, 'Method not allowed');
      const groupId = safeDecodeURIComponent(groupPayMatch[1]).trim();
      const body = await readJsonBody(req);
      const result = db.payPersonalLedgerGroup(groupId, body);
      if (!result) return sendError(res, 404, '借款分组不存在');
      return sendJson(res, 201, { ok: true, ...result });
    }

    // Revoke group payment
    const revokePayMatch = pathname.match(/^\/api\/personal\/ledger\/group-payments\/([^/]+)\/revoke$/);
    if (revokePayMatch) {
      if (method !== 'POST') return sendError(res, 405, 'Method not allowed');
      const paymentId = safeDecodeURIComponent(revokePayMatch[1]).trim();
      const result = db.revokePersonalLedgerGroupPayment(paymentId);
      if (!result) return sendError(res, 404, '组还款记录不存在');
      return sendJson(res, 200, { ok: true, ...result });
    }

    // Groups CRUD
    if (method === 'POST' && pathname === '/api/personal/ledger/groups') {
      const body = await readJsonBody(req);
      const group = db.createPersonalLedgerGroup(body);
      return sendJson(res, 201, { ok: true, group });
    }

    const groupIdMatch = pathname.match(/^\/api\/personal\/ledger\/groups\/([^/]+)$/);
    if (groupIdMatch) {
      const groupId = safeDecodeURIComponent(groupIdMatch[1]).trim();
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const group = db.updatePersonalLedgerGroup(groupId, body);
        if (!group) return sendError(res, 404, '借款分组不存在');
        return sendJson(res, 200, { ok: true, group });
      }
      if (method === 'DELETE') {
        const deleted = db.deletePersonalLedgerGroup(groupId);
        if (!deleted) return sendError(res, 404, '借款分组不存在');
        return sendJson(res, 200, { ok: true, deleted: true, id: groupId });
      }
      return sendError(res, 405, 'Method not allowed');
    }
  }

  return false;
}
