/**
 * Personal Keychain — Bulk Importers (Chrome CSV / Bitwarden JSON / 1Password JSON)
 * & Personal Notes / Legacy Vault Migration Helpers.
 *
 * Staged import batches keep decrypted/raw entries strictly in server memory (10-min TTL)
 * keyed by an opaque `batchId` bound to the unlocking session so plaintext passwords
 * NEVER bounce back to the browser during preview.
 */

import { extractDomain, generateId, maskUsername } from './crypto.mjs';
import { redactSecrets } from '../../../server/lib/secret-redaction.mjs';

const STAGED_BATCH_TTL_MS = 10 * 60 * 1000;
const MAX_IMPORT_ENTRIES = 2000;
const STAGED_BATCHES = new Map();

function pruneExpiredBatches() {
  const now = Date.now();
  for (const [batchId, batch] of STAGED_BATCHES.entries()) {
    if (!batch || batch.expiresAt <= now) {
      STAGED_BATCHES.delete(batchId);
    }
  }
}

function makeHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

/**
 * RFC-4180 compliant CSV parser (handles BOM, CRLF/LF, quoted commas, escaped quotes, multiline fields).
 */
export function parseCsv(rawText) {
  const text = String(rawText ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    row.push(field);
    rows.push(row);
  } else if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => String(cell ?? '').trim() !== ''));
}

export function inferCategory({ title = '', siteUrl = '', username = '', notes = '', rawCategory = '' } = {}) {
  const explicit = String(rawCategory || '').trim().toLowerCase();
  if (['login', 'ssh', 'api_token', 'license_recovery', 'other'].includes(explicit)) {
    return explicit;
  }
  const haystack = `${title} ${siteUrl} ${username} ${explicit}`.toLowerCase();
  if (/\b(?:ssh|sftp|bastion|jumpbox|vps)\b|服务器|主机|跳板机|^ssh:\/\//i.test(haystack)) {
    return 'ssh';
  }
  if (/\b(?:api[_ -]?key|api[_ -]?token|token|pat|secret|bearer|webhook|access[_ -]?key|sk-)\b|令牌|密钥|秘钥/i.test(haystack)) {
    return 'api_token';
  }
  if (/\b(?:license|licence|serial|recovery|backup[_ -]?code|seed|mnemonic)\b|许可|激活码|恢复码|助记词/i.test(haystack)) {
    return 'license_recovery';
  }
  if (siteUrl || explicit.includes('login') || explicit.includes('password') || /\blogin\b|登录|账号/i.test(haystack)) {
    return 'login';
  }
  if (notes && /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i.test(notes)) {
    return 'ssh';
  }
  return 'other';
}

function normalizeParsedEntry(raw) {
  const siteUrl = String(raw.siteUrl ?? '').trim().slice(0, 1024);
  const domain = extractDomain(siteUrl);
  const title = String(raw.title || domain || raw.username || '未命名条目').trim().slice(0, 160);
  const username = String(raw.username ?? '').trim().slice(0, 512);
  const secret = String(raw.secret ?? '');
  const secondarySecret = String(raw.secondarySecret ?? '');
  const notes = String(raw.notes ?? '').slice(0, 32000);
  const customFields = Array.isArray(raw.customFields)
    ? raw.customFields
        .filter((f) => f && String(f.label || '').trim())
        .slice(0, 30)
        .map((f) => ({
          label: String(f.label).trim().slice(0, 100),
          value: String(f.value ?? '').slice(0, 8192),
          sensitive: Boolean(f.sensitive),
        }))
    : [];
  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map((t) => String(t ?? '').trim()).filter(Boolean))].slice(0, 20)
    : [];
  const category = inferCategory({
    title,
    siteUrl,
    username,
    notes,
    rawCategory: raw.category || '',
  });

  return {
    tempId: generateId('imp'),
    title,
    category,
    siteUrl,
    domain,
    username,
    usernamePreview: maskUsername(username),
    secret,
    secondarySecret,
    notes,
    customFields,
    tags,
    hasSecret: Boolean(secret),
  };
}

function parseChromeCsv(content) {
  const rows = parseCsv(content);
  if (rows.length < 2) {
    throw makeHttpError(400, 'CSV 内容为空或缺少数据行');
  }
  const headers = rows[0].map((h) => String(h ?? '').trim().toLowerCase());
  const idxOf = (...names) => {
    for (const n of names) {
      const i = headers.indexOf(n);
      if (i !== -1) return i;
    }
    return -1;
  };

  const nameIdx = idxOf('name', 'title', 'account', 'service');
  const urlIdx = idxOf('url', 'website', 'origin_url', 'origin', 'login_uri', 'uri');
  const userIdx = idxOf('username', 'user', 'login_username', 'email', 'login');
  const passIdx = idxOf('password', 'pass', 'login_password', 'secret');
  const noteIdx = idxOf('note', 'notes', 'comment', 'comments', 'extra');
  const totpIdx = idxOf('totp', 'otp', 'login_totp', 'otpauth');
  const tagIdx = idxOf('tags', 'folder', 'group');

  if (passIdx === -1 && userIdx === -1 && urlIdx === -1) {
    throw makeHttpError(400, '无法识别 CSV 表头，至少需要包含 url / username / password 列');
  }

  const entries = [];
  for (let i = 1; i < rows.length && entries.length < MAX_IMPORT_ENTRIES; i += 1) {
    const cols = rows[i];
    const title = nameIdx >= 0 ? cols[nameIdx] : '';
    const siteUrl = urlIdx >= 0 ? cols[urlIdx] : '';
    const username = userIdx >= 0 ? cols[userIdx] : '';
    const secret = passIdx >= 0 ? cols[passIdx] : '';
    const notes = noteIdx >= 0 ? cols[noteIdx] : '';
    const secondarySecret = totpIdx >= 0 ? cols[totpIdx] : '';
    const rawTags = tagIdx >= 0 ? String(cols[tagIdx] || '') : '';
    if (!String(title || siteUrl || username || secret || notes).trim()) continue;
    const tags = rawTags
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean);
    entries.push(
      normalizeParsedEntry({
        title,
        siteUrl,
        username,
        secret,
        secondarySecret,
        notes,
        tags,
      })
    );
  }
  return entries;
}

function parseBitwardenJson(parsed) {
  const items = Array.isArray(parsed?.items) ? parsed.items : [];
  if (items.length === 0) {
    throw makeHttpError(400, 'Bitwarden JSON 中未找到 items 条目');
  }
  const folderMap = new Map();
  if (Array.isArray(parsed?.folders)) {
    for (const f of parsed.folders) {
      if (f?.id && f?.name) folderMap.set(String(f.id), String(f.name).trim());
    }
  }

  const entries = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if (entries.length >= MAX_IMPORT_ENTRIES) break;
    const login = item.login && typeof item.login === 'object' ? item.login : {};
    const firstUri = Array.isArray(login.uris) && login.uris.length > 0 ? login.uris[0]?.uri || '' : '';
    const customFields = Array.isArray(item.fields)
      ? item.fields.map((f) => ({
          label: String(f?.name || '').trim(),
          value: String(f?.value ?? ''),
          sensitive: Number(f?.type) === 1,
        }))
      : [];
    const folderName = item.folderId ? folderMap.get(String(item.folderId)) : '';
    const tags = folderName ? [folderName] : [];
    const rawCategory = item.type === 1 ? 'login' : item.type === 2 ? 'other' : '';

    entries.push(
      normalizeParsedEntry({
        title: item.name || '',
        category: rawCategory,
        siteUrl: firstUri,
        username: login.username || '',
        secret: login.password || '',
        secondarySecret: login.totp || '',
        notes: item.notes || '',
        customFields,
        tags,
      })
    );
  }
  return entries;
}

function extractOnePasswordRawItems(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed?.items)) return parsed.items;
  if (Array.isArray(parsed?.accounts)) {
    const collected = [];
    for (const acc of parsed.accounts) {
      for (const vault of acc?.vaults || []) {
        if (Array.isArray(vault?.items)) {
          collected.push(...vault.items);
        }
      }
    }
    return collected;
  }
  return [];
}

function parseOnePasswordJson(parsed) {
  const rawItems = extractOnePasswordRawItems(parsed);
  if (rawItems.length === 0) {
    throw makeHttpError(400, '1Password JSON 中未找到有效条目');
  }

  const entries = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    if (entries.length >= MAX_IMPORT_ENTRIES) break;

    const overview = item.overview && typeof item.overview === 'object' ? item.overview : {};
    const details = item.details && typeof item.details === 'object' ? item.details : {};
    const title = item.title || overview.title || item.name || '';
    const rawUrl =
      item.url ||
      overview.url ||
      (Array.isArray(item.urls) && item.urls[0]?.href) ||
      (Array.isArray(overview.urls) && overview.urls[0]?.url) ||
      '';

    const allFields = [];
    if (Array.isArray(item.fields)) allFields.push(...item.fields);
    if (Array.isArray(details.fields)) allFields.push(...details.fields);
    if (Array.isArray(details.loginFields)) allFields.push(...details.loginFields);
    if (Array.isArray(details.sections)) {
      for (const sec of details.sections) {
        if (Array.isArray(sec?.fields)) allFields.push(...sec.fields);
      }
    }

    let username = '';
    let secret = '';
    let secondarySecret = '';
    const customFields = [];

    for (const f of allFields) {
      if (!f || typeof f !== 'object') continue;
      const purpose = String(f.purpose || f.designation || f.id || '').trim().toLowerCase();
      const label = String(f.label || f.title || f.name || f.id || '').trim();
      const type = String(f.type || f.fieldType || '').trim().toLowerCase();
      const val =
        typeof f.value === 'string'
          ? f.value
          : typeof f.value?.concealed === 'string'
            ? f.value.concealed
            : typeof f.value?.string === 'string'
              ? f.value.string
              : typeof f.value?.totp === 'string'
                ? f.value.totp
                : f.value != null && typeof f.value !== 'object'
                  ? String(f.value)
                  : '';

      if (!username && (purpose === 'username' || label.toLowerCase() === 'username')) {
        username = val;
      } else if (!secret && (purpose === 'password' || label.toLowerCase() === 'password')) {
        secret = val;
      } else if (!secondarySecret && (type === 'otp' || type === 'totp' || /totp|otp|one-time/i.test(label))) {
        secondarySecret = val;
      } else if (label && val) {
        customFields.push({
          label,
          value: val,
          sensitive: type === 'concealed' || type === 'password' || /secret|token|key|pass/i.test(label),
        });
      }
    }

    const notes = String(item.notesPlain || details.notesPlain || item.notes || '');
    const tags = Array.isArray(item.tags)
      ? item.tags
      : Array.isArray(overview.tags)
        ? overview.tags
        : [];
    const rawCat = String(item.category || item.categoryUuid || '').toLowerCase();

    entries.push(
      normalizeParsedEntry({
        title,
        category: rawCat.includes('ssh')
          ? 'ssh'
          : rawCat.includes('api')
            ? 'api_token'
            : rawCat.includes('license') || rawCat.includes('software')
              ? 'license_recovery'
              : rawCat.includes('login') || rawCat.includes('password')
                ? 'login'
                : '',
        siteUrl: rawUrl,
        username,
        secret,
        secondarySecret,
        notes,
        customFields,
        tags,
      })
    );
  }
  return entries;
}

/**
 * Parse import content, stage raw entries in server-side memory (10-min TTL),
 * and return ONLY zero-plaintext preview rows + batchId.
 */
export function parseAndStageImport({ format = 'auto', content = '', sessionKey = '', existingItems = [] } = {}) {
  pruneExpiredBatches();
  const raw = String(content ?? '').trim();
  if (!raw) {
    throw makeHttpError(400, '导入内容不能为空');
  }
  if (raw.length > 10 * 1024 * 1024) {
    throw makeHttpError(413, '导入内容超过 10 MiB 限制');
  }

  let detectedFormat = String(format || 'auto').trim().toLowerCase();
  let entries = [];

  const tryJson = () => {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  };

  if (detectedFormat === 'chrome_csv') {
    entries = parseChromeCsv(raw);
  } else if (detectedFormat === 'bitwarden_json') {
    const parsed = tryJson();
    if (!parsed) throw makeHttpError(400, 'Bitwarden JSON 格式无效');
    entries = parseBitwardenJson(parsed);
  } else if (detectedFormat === 'onepassword_json') {
    const parsed = tryJson();
    if (!parsed) throw makeHttpError(400, '1Password JSON 格式无效');
    entries = parseOnePasswordJson(parsed);
  } else {
    // auto-detect
    const parsed = tryJson();
    if (parsed && typeof parsed === 'object') {
      const hasBwShape =
        Array.isArray(parsed.items) &&
        parsed.items.some((it) => it && (it.login || it.secureNote || typeof it.type === 'number'));
      if (hasBwShape) {
        detectedFormat = 'bitwarden_json';
        entries = parseBitwardenJson(parsed);
      } else {
        detectedFormat = 'onepassword_json';
        entries = parseOnePasswordJson(parsed);
      }
    } else {
      detectedFormat = 'chrome_csv';
      entries = parseChromeCsv(raw);
    }
  }

  if (entries.length === 0) {
    throw makeHttpError(400, '未能解析出任何有效条目');
  }

  // Build duplicate index against existing keychain items
  const existingByKey = new Map();
  for (const item of existingItems || []) {
    const tKey = `title:${String(item.title || '').trim().toLowerCase()}`;
    if (item.title) existingByKey.set(tKey, item.title);
    if (item.domain && item.usernamePreview) {
      existingByKey.set(`dom:${item.domain.toLowerCase()}|${item.usernamePreview.toLowerCase()}`, item.title);
    }
  }

  const batchId = generateId('impb');
  const stagedList = entries.map((entry) => {
    const dupTitle =
      (entry.domain && entry.usernamePreview
        ? existingByKey.get(`dom:${entry.domain.toLowerCase()}|${entry.usernamePreview.toLowerCase()}`)
        : '') ||
      existingByKey.get(`title:${entry.title.toLowerCase()}`) ||
      '';
    return {
      ...entry,
      duplicateOfTitle: dupTitle || '',
    };
  });

  STAGED_BATCHES.set(batchId, {
    ownerKey: String(sessionKey || ''),
    expiresAt: Date.now() + STAGED_BATCH_TTL_MS,
    detectedFormat,
    entries: stagedList,
  });

  // Zero-plaintext preview for browser!
  const previewEntries = stagedList.map((e) => ({
    tempId: e.tempId,
    title: e.title,
    category: e.category,
    siteUrl: e.siteUrl,
    domain: e.domain,
    usernamePreview: e.usernamePreview,
    hasSecret: e.hasSecret,
    tags: e.tags,
    duplicateOfTitle: e.duplicateOfTitle,
  }));

  return {
    ok: true,
    batchId,
    detectedFormat,
    count: previewEntries.length,
    entries: previewEntries,
  };
}

/**
 * Pop and return selected entries from a staged import batch (clears batch from memory).
 */
export function consumeStagedImportBatch(batchId, sessionKey, { selectedTempIds = null, skipDuplicates = false } = {}) {
  pruneExpiredBatches();
  const id = String(batchId || '').trim();
  const batch = STAGED_BATCHES.get(id);
  if (!batch) {
    throw makeHttpError(404, '导入批次不存在或已过期，请重新解析文件');
  }
  if (batch.ownerKey && sessionKey && batch.ownerKey !== sessionKey) {
    throw makeHttpError(403, '导入批次与当前会话不匹配，请重新解析');
  }

  STAGED_BATCHES.delete(id);

  const selectedSet = Array.isArray(selectedTempIds) ? new Set(selectedTempIds.map((x) => String(x))) : null;
  const toImport = [];
  let skippedCount = 0;

  for (const entry of batch.entries) {
    if (selectedSet && !selectedSet.has(entry.tempId)) {
      skippedCount += 1;
      continue;
    }
    if (skipDuplicates && entry.duplicateOfTitle) {
      skippedCount += 1;
      continue;
    }
    toImport.push(entry);
  }

  return {
    detectedFormat: batch.detectedFormat,
    entries: toImport,
    skippedCount,
  };
}

const CREDENTIAL_NOTE_RE =
  /(?:密码|口令|账号|用户名|秘钥|密钥|令牌|恢复码|激活码|许可证|ssh|root@|password|passwd|username|api[_ -]?key|access[_ -]?token|secret|token\s*[:=]|sk-[a-z0-9_-]{8,}|ghp_[a-z0-9]{10,}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)/i;

export function inspectPersonalNoteForMigration(row) {
  const title = String(row?.title || '').trim() || '未命名笔记';
  const body = String(row?.body || '');
  const combined = `${title}\n${body}`;
  const looksLikeCredential = CREDENTIAL_NOTE_RE.test(combined);
  const tagMatches = [...combined.matchAll(/(?:^|\s)#([\u4e00-\u9fa5A-Za-z0-9_-]{1,24})/g)].map((m) => m[1]);
  const tags = [...new Set(tagMatches)].slice(0, 10);
  const safePreview = redactSecrets(body.replace(/\s+/g, ' ').trim()).slice(0, 100);

  return {
    id: String(row.id),
    title,
    tags,
    updatedAt: String(row.updated_at || row.created_at || ''),
    looksLikeCredential,
    preview: safePreview,
  };
}

/**
 * Extract structured login fields from a personal note if cleanly detectable,
 * always retaining the full original note text inside encrypted `notes`.
 */
export function extractCredentialPayloadFromNote(row) {
  const title = String(row?.title || '').trim() || '迁移自个人笔记';
  const body = String(row?.body || '');

  let siteUrl = '';
  let username = '';
  let secret = '';

  const urlMatch = body.match(/https?:\/\/[^\s"'<>]+/i);
  if (urlMatch) siteUrl = urlMatch[0].replace(/[),.;，。；]+$/, '');

  const lines = body.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (!username) {
      const uMatch = line.match(/^(?:账号|用户名|登录名|邮箱|username|user|account|login|email)\s*[:：=]\s*(.+)$/i);
      if (uMatch && uMatch[1].trim()) {
        username = uMatch[1].trim().slice(0, 256);
        continue;
      }
    }
    if (!secret) {
      const pMatch = line.match(/^(?:密码|口令|密钥|秘钥|令牌|password|passwd|pwd|secret|token|api[_ -]?key)\s*[:：=]\s*(.+)$/i);
      if (pMatch && pMatch[1].trim()) {
        secret = pMatch[1].trim();
        continue;
      }
    }
  }

  const tagMatches = [...`${title}\n${body}`.matchAll(/(?:^|\s)#([\u4e00-\u9fa5A-Za-z0-9_-]{1,24})/g)].map((m) => m[1]);
  const tags = [...new Set(['迁移-笔记', ...tagMatches])].slice(0, 12);

  return {
    title,
    category: inferCategory({ title, siteUrl, username, notes: body }),
    siteUrl,
    username,
    secret,
    secondarySecret: '',
    notes: body,
    customFields: [],
    tags,
  };
}
