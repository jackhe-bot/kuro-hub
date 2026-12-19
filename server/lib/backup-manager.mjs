import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

export const BACKUP_FORMAT = 'kuro-hub-snapshot-v1';
export const KUROBAK_MAGIC = Buffer.from('KUROBAK1', 'ascii');
export const SQLITE_HEADER_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');
export const BACKUP_SCHEDULE_KEY = 'hub_backup_schedule';
export const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;
export const MAX_BACKUP_UPLOAD_BYTES = 64 * 1024 * 1024;

const MAX_UNCOMPRESSED_TAR_BYTES = 512 * 1024 * 1024;
const MAX_TAR_ENTRIES = 20_000;
const MAX_KUROBAK_HEADER_BYTES = 1024 * 1024;
const DEFAULT_PRE_RESTORE_RETENTION = 5;
const SNAPSHOT_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;
const VALID_KINDS = new Set(['manual', 'auto', 'pre_restore']);
const VALID_FREQUENCIES = new Set(['daily', 'every3days', 'weekly']);
const FREQUENCY_DAYS = Object.freeze({
  daily: 1,
  every3days: 3,
  weekly: 7,
});

export const DEFAULT_BACKUP_SCHEDULE = Object.freeze({
  enabled: true,
  frequency: 'daily',
  hour: 4,
  retentionCount: 7,
  lastAutoBackupAt: '',
  lastAutoBackupStatus: '',
  lastAutoBackupError: '',
  nextRunAt: '',
});

const activeRestores = new Set();

function makeBackupError(statusCode, code, message, extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  err.errorCode = code;
  err.extra = { code, message, ...extra };
  return err;
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function nowIso(ms = Date.now()) {
  return new Date(ms).toISOString();
}

function parseJsonSafe(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

function parseBool(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const s = String(val).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

export function resolveDataDir(db) {
  const raw = db?.dataDir || db?.config?.dataDir || '';
  if (!raw) {
    throw makeBackupError(500, 'BACKUP_CONFIG_ERROR', '无法解析数据目录 dataDir');
  }
  return path.resolve(String(raw));
}

export function resolveDbPath(db) {
  const raw = db?.dbPath || db?.config?.dbPath || '';
  if (raw) return path.resolve(String(raw));
  return path.join(resolveDataDir(db), 'homenet-hub.sqlite');
}

export function getSnapshotDir(db) {
  return path.join(resolveDataDir(db), 'hub-snapshots');
}

function getIndexPath(db) {
  return path.join(getSnapshotDir(db), 'index.json');
}

function formatSnapshotId(date = new Date()) {
  const sh = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  const pad2 = (n) => String(n).padStart(2, '0');
  const y = sh.getUTCFullYear();
  const m = pad2(sh.getUTCMonth() + 1);
  const d = pad2(sh.getUTCDate());
  const hh = pad2(sh.getUTCHours());
  const mm = pad2(sh.getUTCMinutes());
  const ss = pad2(sh.getUTCSeconds());
  const rand = crypto.randomBytes(2).toString('hex');
  return `snap_${y}${m}${d}_${hh}${mm}${ss}_${rand}`;
}

function assertValidSnapshotId(snapshotId) {
  const id = String(snapshotId || '').trim();
  if (!id || !SNAPSHOT_ID_RE.test(id)) {
    throw makeBackupError(400, 'INVALID_SNAPSHOT_ID', '无效的快照 ID');
  }
  return id;
}

// =============================================================================
// Pure-Node POSIX USTAR + PAX Tar Packer & Unpacker (Zero CLI Dependencies)
// =============================================================================

export function assertSafeArchivePath(rawPath) {
  if (typeof rawPath !== 'string') {
    throw makeBackupError(400, 'BACKUP_UNSAFE_ENTRY', '归档路径无效');
  }
  if (!rawPath || rawPath.includes('\0') || rawPath.includes('\\')) {
    throw makeBackupError(400, 'BACKUP_UNSAFE_ENTRY', `检测到非法归档路径: ${rawPath}`);
  }
  if (rawPath.startsWith('/') || /^[a-zA-Z]:/.test(rawPath)) {
    throw makeBackupError(400, 'BACKUP_UNSAFE_ENTRY', `禁止绝对路径归档条目: ${rawPath}`);
  }
  let cleaned = rawPath;
  while (cleaned.startsWith('./')) {
    cleaned = cleaned.slice(2);
  }
  cleaned = cleaned.replace(/\/+$/, '');
  if (!cleaned) {
    throw makeBackupError(400, 'BACKUP_UNSAFE_ENTRY', '检测到空归档路径');
  }
  const segments = cleaned.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw makeBackupError(400, 'BACKUP_UNSAFE_ENTRY', `检测到路径穿越归档条目: ${rawPath}`);
    }
  }
  return segments.join('/');
}

function writeOctal(buf, offset, length, value) {
  const num = Math.max(0, Math.floor(Number(value) || 0));
  const oct = num.toString(8);
  const maxDigits = length - 1;
  const padded = oct.length > maxDigits ? '0'.repeat(maxDigits) : oct.padStart(maxDigits, '0');
  buf.write(padded, offset, maxDigits, 'ascii');
  buf[offset + maxDigits] = 0;
}

function readOctal(buf, offset, length) {
  const raw = buf.subarray(offset, offset + length).toString('ascii').replace(/\0.*$/, '').trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) {
    throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', 'Tar 头八进制字段无效');
  }
  return Number.parseInt(raw, 8);
}

function computeHeaderChecksum(header) {
  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum += i >= 148 && i < 156 ? 0x20 : header[i];
  }
  return sum;
}

function buildTarHeader({ name, size, mtimeSec, mode = 0o644, typeflag = '0' }) {
  const header = Buffer.alloc(512, 0);
  const nameBuf = Buffer.from(name, 'utf8');
  nameBuf.copy(header, 0, 0, Math.min(nameBuf.length, 99));

  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size <= 0o77777777777 ? size : 0);
  writeOctal(header, 136, 12, mtimeSec);

  // Fill checksum field with spaces before computing
  header.fill(0x20, 148, 156);
  header[156] = typeflag.charCodeAt(0);

  // USTAR magic + version
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  header.write('kuro', 265, 4, 'ascii');
  header.write('kuro', 297, 4, 'ascii');

  const chksum = computeHeaderChecksum(header);
  const chksumOct = chksum.toString(8).padStart(6, '0');
  header.write(chksumOct, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function encodePaxRecord(key, value) {
  const payload = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(payload, 'utf8') + 1;
  while (true) {
    const candidate = `${len}${payload}`;
    const actual = Buffer.byteLength(candidate, 'utf8');
    if (actual === len) {
      return Buffer.from(candidate, 'utf8');
    }
    len = actual;
  }
}

function parsePaxRecords(buf) {
  const out = {};
  let pos = 0;
  while (pos < buf.length) {
    const spaceIdx = buf.indexOf(0x20, pos);
    if (spaceIdx <= pos) {
      throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', 'PAX 扩展头解析失败');
    }
    const lenStr = buf.subarray(pos, spaceIdx).toString('ascii');
    if (!/^\d+$/.test(lenStr)) {
      throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', 'PAX 扩展头长度字段无效');
    }
    const recLen = Number.parseInt(lenStr, 10);
    if (!Number.isInteger(recLen) || recLen <= 0 || pos + recLen > buf.length) {
      throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', 'PAX 扩展头长度越界');
    }
    const recBuf = buf.subarray(spaceIdx + 1, pos + recLen);
    const end = recBuf.length > 0 && recBuf[recBuf.length - 1] === 0x0a ? recBuf.length - 1 : recBuf.length;
    const eqIdx = recBuf.indexOf(0x3d);
    if (eqIdx > 0 && eqIdx < end) {
      const k = recBuf.subarray(0, eqIdx).toString('utf8');
      const v = recBuf.subarray(eqIdx + 1, end).toString('utf8');
      out[k] = v;
    }
    pos += recLen;
  }
  return out;
}

function isZeroBlock(buf, offset) {
  const end = Math.min(buf.length, offset + 512);
  for (let i = offset; i < end; i++) {
    if (buf[i] !== 0) return false;
  }
  return true;
}

function padBlock(size) {
  const rem = size % 512;
  return rem === 0 ? 0 : 512 - rem;
}

function makeAsciiFallbackName(relPath, idx) {
  const asciiOnly = relPath.replace(/[^\x20-\x7e]/g, '_').replace(/\/+/g, '/');
  if (asciiOnly.length <= 95 && asciiOnly.length > 0) return asciiOnly;
  const ext = path.posix.extname(asciiOnly).slice(0, 12);
  return `pax_entry_${idx}${ext}`;
}

export function packTar(entries) {
  if (!Array.isArray(entries)) {
    throw makeBackupError(500, 'BACKUP_PACK_ERROR', 'Tar 条目列表无效');
  }
  const chunks = [];
  let idx = 0;

  for (const entry of entries) {
    idx += 1;
    const safeName = assertSafeArchivePath(String(entry.name || ''));
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '');
    const mtimeSec = Math.floor((entry.mtimeMs ?? Date.now()) / 1000);
    const mode = entry.mode ?? 0o644;

    const nameByteLen = Buffer.byteLength(safeName, 'utf8');
    const hasNonAscii = /[^\x20-\x7e]/.test(safeName);
    const needsPax = nameByteLen > 99 || hasNonAscii || data.length > 0o77777777777;

    if (needsPax) {
      const paxParts = [encodePaxRecord('path', safeName)];
      if (data.length > 0o77777777777) {
        paxParts.push(encodePaxRecord('size', String(data.length)));
      }
      const paxData = Buffer.concat(paxParts);
      const paxHeader = buildTarHeader({
        name: `PaxHeaders.0/entry_${idx}`,
        size: paxData.length,
        mtimeSec,
        mode: 0o644,
        typeflag: 'x',
      });
      chunks.push(paxHeader, paxData);
      const paxPad = padBlock(paxData.length);
      if (paxPad > 0) chunks.push(Buffer.alloc(paxPad, 0));
    }

    const headerName = needsPax ? makeAsciiFallbackName(safeName, idx) : safeName;
    const fileHeader = buildTarHeader({
      name: headerName,
      size: data.length,
      mtimeSec,
      mode,
      typeflag: '0',
    });
    chunks.push(fileHeader, data);
    const filePad = padBlock(data.length);
    if (filePad > 0) chunks.push(Buffer.alloc(filePad, 0));
  }

  // Two 512-byte zero blocks mark end-of-archive
  chunks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(chunks);
}

export function unpackTar(tarBuffer) {
  if (!Buffer.isBuffer(tarBuffer) || tarBuffer.length < 1024) {
    throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', '备份归档文件不完整或不是有效的 Tar 文件');
  }
  const entries = [];
  const seenNames = new Set();
  let offset = 0;
  let pendingPax = null;
  let pendingGnuLongName = null;
  let totalBytes = 0;

  while (offset + 512 <= tarBuffer.length) {
    if (isZeroBlock(tarBuffer, offset)) {
      offset += 512;
      if (offset + 512 <= tarBuffer.length && isZeroBlock(tarBuffer, offset)) {
        break;
      }
      continue;
    }

    const header = tarBuffer.subarray(offset, offset + 512);
    const storedChecksum = readOctal(header, 148, 8);
    const expectedChecksum = computeHeaderChecksum(header);
    if (storedChecksum !== expectedChecksum) {
      throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', 'Tar 归档头校验失败，文件可能已损坏');
    }

    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const rawPrefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const typeflagByte = header[156];
    const typeflag = typeflagByte === 0 ? '0' : String.fromCharCode(typeflagByte);
    let size = readOctal(header, 124, 12);
    const mtimeSec = readOctal(header, 136, 12);

    offset += 512;

    if (pendingPax && pendingPax.size !== undefined && (typeflag === '0' || typeflag === '5')) {
      const paxSize = Number.parseInt(pendingPax.size, 10);
      if (Number.isSafeInteger(paxSize) && paxSize >= 0) {
        size = paxSize;
      }
    }

    if (offset + size > tarBuffer.length) {
      throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', 'Tar 条目内容被截断');
    }

    const dataSlice = tarBuffer.subarray(offset, offset + size);
    offset += size + padBlock(size);

    if (typeflag === 'x') {
      pendingPax = parsePaxRecords(dataSlice);
      continue;
    }
    if (typeflag === 'g') {
      // Global PAX header — skip safely
      continue;
    }
    if (typeflag === 'L') {
      pendingGnuLongName = dataSlice.toString('utf8').replace(/\0.*$/, '');
      continue;
    }

    // Reject symlinks, hardlinks, device nodes, FIFOs
    if (typeflag === '1' || typeflag === '2' || typeflag === '3' || typeflag === '4' || typeflag === '6') {
      throw makeBackupError(400, 'BACKUP_UNSAFE_ENTRY', `备份归档包含禁止的链接或特殊文件条目 (type=${typeflag})`);
    }

    const resolvedRawName =
      pendingPax?.path ||
      pendingGnuLongName ||
      (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
    pendingPax = null;
    pendingGnuLongName = null;

    if (typeflag === '5') {
      // Directory entry: still validate path safety
      assertSafeArchivePath(resolvedRawName);
      continue;
    }

    if (typeflag !== '0') {
      throw makeBackupError(400, 'BACKUP_UNSAFE_ENTRY', `不支持的 Tar 条目类型: ${typeflag}`);
    }

    const safeName = assertSafeArchivePath(resolvedRawName);
    if (seenNames.has(safeName)) {
      throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', `备份归档包含重复路径: ${safeName}`);
    }
    seenNames.add(safeName);

    if (entries.length >= MAX_TAR_ENTRIES) {
      throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', '备份归档文件数超过安全上限');
    }
    totalBytes += size;
    if (totalBytes > MAX_UNCOMPRESSED_TAR_BYTES) {
      throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', '备份归档解压体积超过安全上限');
    }

    entries.push({
      name: safeName,
      data: Buffer.from(dataSlice),
      size,
      mtimeMs: mtimeSec * 1000,
    });
  }

  return entries;
}

// =============================================================================
// Optional Passphrase Encryption (.kurobak AES-256-GCM + scrypt)
// =============================================================================

export function isEncryptedBackupBuffer(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 12 && buffer.subarray(0, 8).equals(KUROBAK_MAGIC);
}

export function parseEncryptedEnvelope(buffer) {
  if (!isEncryptedBackupBuffer(buffer)) {
    throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', '不是有效的加密备份文件');
  }
  const headerLen = buffer.readUInt32BE(8);
  if (headerLen <= 0 || headerLen > MAX_KUROBAK_HEADER_BYTES || 12 + headerLen > buffer.length) {
    throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', '加密备份文件头长度无效或已损坏');
  }
  let header;
  try {
    header = JSON.parse(buffer.subarray(12, 12 + headerLen).toString('utf8'));
  } catch {
    throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', '加密备份文件头 JSON 已损坏');
  }
  if (
    !header ||
    typeof header !== 'object' ||
    header.v !== 1 ||
    header.alg !== 'aes-256-gcm' ||
    header.kdf !== 'scrypt' ||
    typeof header.saltHex !== 'string' ||
    typeof header.ivHex !== 'string' ||
    typeof header.tagHex !== 'string'
  ) {
    throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', '不支持的加密备份格式或文件头字段缺失');
  }
  const ciphertext = buffer.subarray(12 + headerLen);
  return { header, ciphertext };
}

export function encryptBackupBuffer(gzipBuffer, passphrase, meta = {}) {
  const pass = String(passphrase || '');
  if (pass.length < 4) {
    throw makeBackupError(400, 'INVALID_PASSPHRASE_LENGTH', '加密口令长度至少需要 4 个字符');
  }
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(pass, salt, 32, { N: 16384, r: 8, p: 1 });
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(gzipBuffer), cipher.final()]);
  const tag = cipher.getAuthTag();

  const headerObj = {
    v: 1,
    alg: 'aes-256-gcm',
    kdf: 'scrypt',
    saltHex: salt.toString('hex'),
    ivHex: iv.toString('hex'),
    tagHex: tag.toString('hex'),
    meta: {
      snapshotId: meta.snapshotId || '',
      createdAt: meta.createdAt || '',
      kind: meta.kind || 'manual',
      label: meta.label || '',
      appVersion: meta.appVersion || '1.0.0',
      encrypted: true,
      counts: meta.counts || {},
    },
  };
  const headerBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(headerBuf.length, 0);
  return Buffer.concat([KUROBAK_MAGIC, lenBuf, headerBuf, ciphertext]);
}

export function decryptBackupBuffer(buffer, passphrase) {
  const { header, ciphertext } = parseEncryptedEnvelope(buffer);
  const pass = typeof passphrase === 'string' ? passphrase : '';
  if (!pass) {
    throw makeBackupError(400, 'PASSPHRASE_REQUIRED', '该加密备份需要输入解密口令');
  }
  try {
    const salt = Buffer.from(header.saltHex, 'hex');
    const iv = Buffer.from(header.ivHex, 'hex');
    const tag = Buffer.from(header.tagHex, 'hex');
    if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) {
      throw new Error('Invalid crypto params');
    }
    const key = crypto.scryptSync(pass, salt, 32, { N: 16384, r: 8, p: 1 });
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return { gzipBuffer: plain, header };
  } catch {
    throw makeBackupError(400, 'INVALID_PASSPHRASE', '解密口令错误或备份文件已损坏');
  }
}

// =============================================================================
// Live Data Footprint & Directory Walking
// =============================================================================

function walkDirectoryFiles(rootDir) {
  const files = [];
  let totalBytes = 0;
  if (!fs.existsSync(rootDir)) {
    return { files, totalBytes };
  }
  const visit = (currentDir, relPrefix) => {
    const dirents = fs.readdirSync(currentDir, { withFileTypes: true });
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirents) {
      if (d.isSymbolicLink()) continue;
      const absPath = path.join(currentDir, d.name);
      const relPosix = relPrefix ? `${relPrefix}/${d.name}` : d.name;
      if (d.isDirectory()) {
        visit(absPath, relPosix);
      } else if (d.isFile()) {
        const stat = fs.statSync(absPath);
        totalBytes += stat.size;
        files.push({
          absPath,
          relPosix,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      }
    }
  };
  visit(rootDir, '');
  return { files, totalBytes };
}

function getFileSizeSafe(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function safeTableCount(sqliteDb, tableName, whereClause = '') {
  try {
    const exists = sqliteDb
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName);
    if (!exists) return 0;
    const sql = whereClause
      ? `SELECT COUNT(*) AS cnt FROM ${tableName} WHERE ${whereClause}`
      : `SELECT COUNT(*) AS cnt FROM ${tableName}`;
    const row = sqliteDb.prepare(sql).get();
    return Number(row?.cnt || 0);
  } catch {
    return 0;
  }
}

function safePortalServiceCount(sqliteDb) {
  try {
    const exists = sqliteDb
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'portal_config'")
      .get();
    if (!exists) return 0;
    const row = sqliteDb.prepare('SELECT body FROM portal_config WHERE id = 1').get();
    if (!row?.body) return 0;
    const parsed = JSON.parse(row.body);
    return Array.isArray(parsed?.services) ? parsed.services.length : 0;
  } catch {
    return 0;
  }
}

function collectDatabaseCounts(sqliteDb, { attachmentsFileCount = 0, artifactsFileCount = 0 } = {}) {
  const dbAttachments = safeTableCount(sqliteDb, 'personal_attachments');
  const dbArtifacts = safeTableCount(sqliteDb, 'agent_chat_artifacts');
  return {
    notes: safeTableCount(sqliteDb, 'personal_notes', "deleted_at = ''"),
    ledger: safeTableCount(sqliteDb, 'personal_ledger_entries', "deleted_at = ''"),
    chatRooms: safeTableCount(sqliteDb, 'agent_chat_rooms'),
    chatMessages: safeTableCount(sqliteDb, 'agent_chat_messages'),
    memories: safeTableCount(sqliteDb, 'assistant_memories', "status != 'deleted'"),
    homepageServices: safePortalServiceCount(sqliteDb),
    personalAttachments: Math.max(dbAttachments, attachmentsFileCount),
    artifacts: Math.max(dbArtifacts, artifactsFileCount),
  };
}

export function getDataFootprint(db) {
  const dataDir = resolveDataDir(db);
  const dbPath = resolveDbPath(db);
  const dbBytes =
    getFileSizeSafe(dbPath) +
    getFileSizeSafe(`${dbPath}-wal`) +
    getFileSizeSafe(`${dbPath}-shm`);

  const attachmentsWalk = walkDirectoryFiles(path.join(dataDir, 'personal-attachments'));
  const artifactsWalk = walkDirectoryFiles(path.join(dataDir, 'artifacts'));

  const snapshotDir = getSnapshotDir(db);
  let snapshotsBytes = 0;
  let snapshotsCount = 0;
  if (fs.existsSync(snapshotDir)) {
    for (const d of fs.readdirSync(snapshotDir, { withFileTypes: true })) {
      if (!d.isFile()) continue;
      if (d.name.endsWith('.tar.gz') || d.name.endsWith('.kurobak')) {
        snapshotsCount += 1;
        snapshotsBytes += getFileSizeSafe(path.join(snapshotDir, d.name));
      }
    }
  }

  const counts = collectDatabaseCounts(db.db, {
    attachmentsFileCount: attachmentsWalk.files.length,
    artifactsFileCount: artifactsWalk.files.length,
  });

  const sizes = {
    dbBytes,
    attachmentsBytes: attachmentsWalk.totalBytes,
    artifactsBytes: artifactsWalk.totalBytes,
  };

  return {
    dbBytes,
    attachmentsBytes: attachmentsWalk.totalBytes,
    artifactsBytes: artifactsWalk.totalBytes,
    totalBytes: dbBytes + attachmentsWalk.totalBytes + artifactsWalk.totalBytes,
    snapshotsBytes,
    snapshotsCount,
    counts,
    sizes,
  };
}

// =============================================================================
// Snapshot Index Management (Instantaneous Listing)
// =============================================================================

function readIndexFile(db) {
  const idxPath = getIndexPath(db);
  if (!fs.existsSync(idxPath)) {
    return { version: 1, snapshots: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.snapshots && typeof parsed.snapshots === 'object') {
      return { version: 1, snapshots: { ...parsed.snapshots } };
    }
  } catch {
    // rebuild on corrupt index
  }
  return { version: 1, snapshots: {} };
}

function writeIndexFile(db, indexObj) {
  const snapshotDir = getSnapshotDir(db);
  fs.mkdirSync(snapshotDir, { recursive: true });
  const idxPath = getIndexPath(db);
  const tmpPath = `${idxPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify({ version: 1, snapshots: indexObj.snapshots || {} }, null, 2), 'utf8');
  fs.renameSync(tmpPath, idxPath);
}

function inspectArchiveMetadataQuick(filePath, filename) {
  const buf = fs.readFileSync(filePath);
  const stat = fs.statSync(filePath);
  const sha256 = sha256Hex(buf);
  const fallbackId = filename.replace(/\.(tar\.gz|kurobak)$/i, '');
  const fallbackCreatedAt = stat.mtime.toISOString();

  if (isEncryptedBackupBuffer(buf)) {
    try {
      const { header } = parseEncryptedEnvelope(buf);
      const m = header.meta || {};
      return {
        id: m.snapshotId || fallbackId,
        filename,
        kind: VALID_KINDS.has(m.kind) ? m.kind : 'manual',
        label: String(m.label || ''),
        encrypted: true,
        sizeBytes: buf.length,
        sha256,
        createdAt: m.createdAt || fallbackCreatedAt,
        counts: m.counts && typeof m.counts === 'object' ? m.counts : {},
        sizes: m.sizes && typeof m.sizes === 'object' ? m.sizes : undefined,
        appVersion: String(m.appVersion || '1.0.0'),
      };
    } catch {
      return {
        id: fallbackId,
        filename,
        kind: 'manual',
        label: '',
        encrypted: true,
        sizeBytes: buf.length,
        sha256,
        createdAt: fallbackCreatedAt,
        counts: {},
        appVersion: '1.0.0',
      };
    }
  }

  try {
    const tarBuf = zlib.gunzipSync(buf, { maxOutputLength: MAX_UNCOMPRESSED_TAR_BYTES });
    const entries = unpackTar(tarBuf);
    const manifestEntry = entries.find((e) => e.name === 'manifest.json');
    const manifest = manifestEntry ? JSON.parse(manifestEntry.data.toString('utf8')) : null;
    if (manifest && typeof manifest === 'object') {
      return {
        id: manifest.snapshotId || fallbackId,
        filename,
        kind: VALID_KINDS.has(manifest.kind) ? manifest.kind : 'manual',
        label: String(manifest.label || ''),
        encrypted: false,
        sizeBytes: buf.length,
        sha256,
        createdAt: manifest.createdAt || fallbackCreatedAt,
        counts: manifest.counts && typeof manifest.counts === 'object' ? manifest.counts : {},
        sizes: manifest.sizes && typeof manifest.sizes === 'object' ? manifest.sizes : undefined,
        appVersion: String(manifest.appVersion || '1.0.0'),
      };
    }
  } catch {
    // fallback below
  }

  return {
    id: fallbackId,
    filename,
    kind: 'manual',
    label: '',
    encrypted: false,
    sizeBytes: buf.length,
    sha256,
    createdAt: fallbackCreatedAt,
    counts: {},
    appVersion: '1.0.0',
  };
}

export function listSnapshots(db) {
  const snapshotDir = getSnapshotDir(db);
  if (!fs.existsSync(snapshotDir)) {
    return [];
  }

  const index = readIndexFile(db);
  const filesOnDisk = new Map();
  for (const d of fs.readdirSync(snapshotDir, { withFileTypes: true })) {
    if (!d.isFile()) continue;
    if (!d.name.endsWith('.tar.gz') && !d.name.endsWith('.kurobak')) continue;
    filesOnDisk.set(d.name, path.join(snapshotDir, d.name));
  }

  let dirty = false;
  const matchedFiles = new Set();

  // Prune index entries whose files no longer exist
  for (const [id, entry] of Object.entries(index.snapshots)) {
    if (!entry || !entry.filename || !filesOnDisk.has(entry.filename)) {
      delete index.snapshots[id];
      dirty = true;
    } else {
      matchedFiles.add(entry.filename);
    }
  }

  // Index any archive files on disk that are not yet in index.json
  for (const [filename, filePath] of filesOnDisk.entries()) {
    if (matchedFiles.has(filename)) continue;
    const meta = inspectArchiveMetadataQuick(filePath, filename);
    index.snapshots[meta.id] = meta;
    dirty = true;
  }

  if (dirty) {
    try {
      writeIndexFile(db, index);
    } catch {
      // non-fatal
    }
  }

  return Object.values(index.snapshots).sort((a, b) => {
    const ta = Date.parse(a.createdAt || '') || 0;
    const tb = Date.parse(b.createdAt || '') || 0;
    if (tb !== ta) return tb - ta;
    return String(b.id || '').localeCompare(String(a.id || ''));
  });
}

export function getSnapshotFile(db, snapshotId) {
  const id = assertValidSnapshotId(snapshotId);
  const snapshotDir = getSnapshotDir(db);
  const snapshots = listSnapshots(db);
  const entry = snapshots.find((s) => s.id === id);
  if (!entry) {
    throw makeBackupError(404, 'SNAPSHOT_NOT_FOUND', `未找到快照: ${id}`);
  }
  const filePath = path.resolve(snapshotDir, entry.filename);
  const resolvedRoot = path.resolve(snapshotDir);
  if (!filePath.startsWith(resolvedRoot + path.sep) || !fs.existsSync(filePath)) {
    throw makeBackupError(404, 'SNAPSHOT_NOT_FOUND', `快照文件不存在: ${id}`);
  }
  return { entry, filePath };
}

// =============================================================================
// Snapshot Creation & Retention Pruning
// =============================================================================

function computePayloadSha256(entries) {
  const hash = crypto.createHash('sha256');
  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of sorted) {
    hash.update(entry.name, 'utf8');
    hash.update('\0');
    hash.update(String(entry.data.length), 'ascii');
    hash.update('\0');
    hash.update(entry.data);
  }
  return hash.digest('hex');
}

function createConsistentSqliteCopy(db, tempDbPath) {
  const escaped = tempDbPath.replace(/'/g, "''");
  try {
    db.db.exec(`VACUUM INTO '${escaped}'`);
    if (fs.existsSync(tempDbPath) && fs.statSync(tempDbPath).size >= 100) {
      return;
    }
  } catch {
    // Fallback to WAL checkpoint + copy
  }
  try {
    db.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // ignore if non-WAL
  }
  fs.copyFileSync(resolveDbPath(db), tempDbPath);
}

export function pruneSnapshots(
  db,
  { retentionCount = null, preRestoreRetention = DEFAULT_PRE_RESTORE_RETENTION } = {}
) {
  const schedule = getBackupSchedule(db);
  const keepAuto = Math.max(1, Math.min(30, Number(retentionCount ?? schedule.retentionCount) || 7));
  const keepPreRestore = Math.max(1, Math.min(30, Number(preRestoreRetention) || DEFAULT_PRE_RESTORE_RETENTION));

  const all = listSnapshots(db);
  const autoSnaps = all.filter((s) => s.kind === 'auto');
  const preRestoreSnaps = all.filter((s) => s.kind === 'pre_restore');

  const toDelete = [];
  if (autoSnaps.length > keepAuto) {
    toDelete.push(...autoSnaps.slice(keepAuto));
  }
  if (preRestoreSnaps.length > keepPreRestore) {
    toDelete.push(...preRestoreSnaps.slice(keepPreRestore));
  }

  if (toDelete.length === 0) {
    return { deletedIds: [] };
  }

  const snapshotDir = getSnapshotDir(db);
  const index = readIndexFile(db);
  const deletedIds = [];

  for (const snap of toDelete) {
    const filePath = path.join(snapshotDir, snap.filename);
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore unlink race
    }
    delete index.snapshots[snap.id];
    deletedIds.push(snap.id);
  }

  writeIndexFile(db, index);
  return { deletedIds };
}

export function createSnapshot(db, options = {}) {
  const rawKind = String(options.kind || 'manual').trim().toLowerCase();
  const kind = VALID_KINDS.has(rawKind) ? rawKind : 'manual';
  const label = String(options.label ?? '').trim().slice(0, 120);
  const passphrase = typeof options.passphrase === 'string' ? options.passphrase : '';
  const actor = String(options.actor || 'admin');
  const appVersion = String(options.appVersion || db?.config?.version || '1.0.0');
  const nowDate = options.nowDate instanceof Date ? options.nowDate : new Date();

  if (passphrase.length > 0 && passphrase.length < 4) {
    throw makeBackupError(400, 'INVALID_PASSPHRASE_LENGTH', '加密口令长度至少需要 4 个字符');
  }

  const encrypted = passphrase.length >= 4;
  const dataDir = resolveDataDir(db);
  const snapshotDir = getSnapshotDir(db);
  fs.mkdirSync(snapshotDir, { recursive: true });

  const snapshotId = formatSnapshotId(nowDate);
  const createdAt = nowDate.toISOString();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-snap-'));

  try {
    const tempDbPath = path.join(tmpDir, 'homenet-hub.sqlite');
    createConsistentSqliteCopy(db, tempDbPath);
    const dbBuffer = fs.readFileSync(tempDbPath);
    if (dbBuffer.length < 100 || !dbBuffer.subarray(0, 16).equals(SQLITE_HEADER_MAGIC)) {
      throw makeBackupError(500, 'BACKUP_DB_INVALID', '生成的 SQLite 快照校验失败');
    }

    const attachmentsWalk = walkDirectoryFiles(path.join(dataDir, 'personal-attachments'));
    const artifactsWalk = walkDirectoryFiles(path.join(dataDir, 'artifacts'));

    const payloadEntries = [
      {
        name: 'db/homenet-hub.sqlite',
        data: dbBuffer,
        mtimeMs: nowDate.getTime(),
      },
    ];

    for (const f of attachmentsWalk.files) {
      payloadEntries.push({
        name: `files/personal-attachments/${f.relPosix}`,
        data: fs.readFileSync(f.absPath),
        mtimeMs: f.mtimeMs,
      });
    }
    for (const f of artifactsWalk.files) {
      payloadEntries.push({
        name: `files/artifacts/${f.relPosix}`,
        data: fs.readFileSync(f.absPath),
        mtimeMs: f.mtimeMs,
      });
    }

    // Read counts from the consistent snapshot DB so counts match snapshot state exactly
    let counts;
    const snapReadDb = new DatabaseSync(tempDbPath, { readOnly: true });
    try {
      counts = collectDatabaseCounts(snapReadDb, {
        attachmentsFileCount: attachmentsWalk.files.length,
        artifactsFileCount: artifactsWalk.files.length,
      });
    } finally {
      snapReadDb.close();
    }

    const sizes = {
      dbBytes: dbBuffer.length,
      attachmentsBytes: attachmentsWalk.totalBytes,
      artifactsBytes: artifactsWalk.totalBytes,
    };

    const payloadSha256 = computePayloadSha256(payloadEntries);

    const manifest = {
      format: BACKUP_FORMAT,
      snapshotId,
      createdAt,
      kind,
      label,
      appVersion,
      encrypted,
      counts,
      sizes,
      payloadSha256,
    };

    const tarEntries = [
      {
        name: 'manifest.json',
        data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
        mtimeMs: nowDate.getTime(),
      },
      ...payloadEntries,
    ];

    const tarBuffer = packTar(tarEntries);
    const gzipBuffer = zlib.gzipSync(tarBuffer, { level: 6 });

    const finalBuffer = encrypted
      ? encryptBackupBuffer(gzipBuffer, passphrase, {
          snapshotId,
          createdAt,
          kind,
          label,
          appVersion,
          counts,
        })
      : gzipBuffer;

    const ext = encrypted ? '.kurobak' : '.tar.gz';
    const filename = `${snapshotId}${ext}`;
    const destPath = path.join(snapshotDir, filename);
    const tmpDestPath = path.join(snapshotDir, `.${filename}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
    fs.writeFileSync(tmpDestPath, finalBuffer);
    fs.renameSync(tmpDestPath, destPath);

    const sha256 = sha256Hex(finalBuffer);
    const record = {
      id: snapshotId,
      filename,
      kind,
      label,
      encrypted,
      sizeBytes: finalBuffer.length,
      sha256,
      createdAt,
      counts,
      sizes,
      appVersion,
    };

    const index = readIndexFile(db);
    index.snapshots[snapshotId] = record;
    writeIndexFile(db, index);

    if (kind === 'auto' || kind === 'pre_restore') {
      pruneSnapshots(db);
    }

    db.addAudit?.({
      actor,
      module: 'backup',
      action: 'create_snapshot',
      target: snapshotId,
      detail: `kind=${kind}, encrypted=${encrypted}, size=${finalBuffer.length}${label ? `, label=${label}` : ''}`,
    });

    return {
      ...record,
      manifest,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function deleteSnapshot(db, snapshotId, { actor = 'admin' } = {}) {
  const { entry, filePath } = getSnapshotFile(db, snapshotId);
  fs.unlinkSync(filePath);
  const index = readIndexFile(db);
  delete index.snapshots[entry.id];
  writeIndexFile(db, index);

  db.addAudit?.({
    actor,
    module: 'backup',
    action: 'delete_snapshot',
    target: entry.id,
    detail: `Deleted ${entry.filename} (${entry.kind})`,
  });

  return { ok: true, deletedId: entry.id };
}

// =============================================================================
// Schedule Persistence & Automatic Backup Runner (Asia/Shanghai)
// =============================================================================

function getShanghaiParts(ms) {
  const d = new Date(ms + SHANGHAI_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth(),
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    dayStartUtcMs: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - SHANGHAI_OFFSET_MS,
  };
}

export function computeNextRunAt(schedule, nowMs = Date.now()) {
  if (!schedule?.enabled) return '';
  const hour = Math.max(0, Math.min(23, Math.floor(Number(schedule.hour ?? 4))));
  const intervalDays = FREQUENCY_DAYS[schedule.frequency] || 1;
  const shNow = getShanghaiParts(nowMs);
  const todaySlotUtcMs = shNow.dayStartUtcMs + hour * 3600_000;

  if (schedule.lastAutoBackupAt) {
    const lastMs = Date.parse(schedule.lastAutoBackupAt);
    if (Number.isFinite(lastMs)) {
      const shLast = getShanghaiParts(lastMs);
      const nextScheduledSlotMs =
        shLast.dayStartUtcMs + intervalDays * 86400_000 + hour * 3600_000;
      if (nextScheduledSlotMs > nowMs) {
        return new Date(nextScheduledSlotMs).toISOString();
      }
    }
  }

  const nextMs = nowMs < todaySlotUtcMs ? todaySlotUtcMs : todaySlotUtcMs + 86400_000;
  return new Date(nextMs).toISOString();
}

export function isAutoBackupDue(schedule, nowMs = Date.now()) {
  if (!schedule?.enabled) return false;
  const hour = Math.max(0, Math.min(23, Math.floor(Number(schedule.hour ?? 4))));
  const intervalDays = FREQUENCY_DAYS[schedule.frequency] || 1;
  const shNow = getShanghaiParts(nowMs);
  const todaySlotUtcMs = shNow.dayStartUtcMs + hour * 3600_000;

  if (!schedule.lastAutoBackupAt) {
    return nowMs >= todaySlotUtcMs;
  }

  const lastMs = Date.parse(schedule.lastAutoBackupAt);
  if (!Number.isFinite(lastMs)) {
    return nowMs >= todaySlotUtcMs;
  }

  const shLast = getShanghaiParts(lastMs);
  const daysDiff = Math.round((shNow.dayStartUtcMs - shLast.dayStartUtcMs) / 86400_000);
  if (daysDiff > intervalDays) {
    return true;
  }
  if (daysDiff === intervalDays) {
    return nowMs >= todaySlotUtcMs;
  }
  return false;
}

export function getBackupSchedule(db, nowDate = new Date()) {
  let stored = {};
  try {
    const row = db.db.prepare('SELECT value_json FROM settings WHERE key = ?').get(BACKUP_SCHEDULE_KEY);
    if (row?.value_json) {
      stored = parseJsonSafe(row.value_json, {});
    }
  } catch {
    stored = {};
  }

  const enabled = parseBool(stored.enabled, DEFAULT_BACKUP_SCHEDULE.enabled);
  const frequency = VALID_FREQUENCIES.has(stored.frequency)
    ? stored.frequency
    : DEFAULT_BACKUP_SCHEDULE.frequency;
  const rawHour = Number(stored.hour);
  const hour =
    Number.isFinite(rawHour) && rawHour >= 0 && rawHour <= 23
      ? Math.floor(rawHour)
      : DEFAULT_BACKUP_SCHEDULE.hour;
  const rawRetention = Number(stored.retentionCount);
  const retentionCount =
    Number.isFinite(rawRetention) && rawRetention >= 1 && rawRetention <= 30
      ? Math.floor(rawRetention)
      : DEFAULT_BACKUP_SCHEDULE.retentionCount;

  const schedule = {
    enabled,
    frequency,
    hour,
    retentionCount,
    lastAutoBackupAt: String(stored.lastAutoBackupAt || ''),
    lastAutoBackupStatus: String(stored.lastAutoBackupStatus || ''),
    lastAutoBackupError: String(stored.lastAutoBackupError || ''),
    nextRunAt: '',
  };
  schedule.nextRunAt = computeNextRunAt(schedule, nowDate.getTime());
  return schedule;
}

export function saveBackupSchedule(db, patch = {}, nowDate = new Date()) {
  if (!patch || typeof patch !== 'object') {
    throw makeBackupError(400, 'INVALID_SCHEDULE', '定时备份配置格式无效');
  }
  const current = getBackupSchedule(db, nowDate);
  const next = { ...current };

  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') {
      throw makeBackupError(400, 'INVALID_SCHEDULE', 'enabled 必须为布尔值');
    }
    next.enabled = patch.enabled;
  }

  if (patch.frequency !== undefined) {
    const freq = String(patch.frequency).trim();
    if (!VALID_FREQUENCIES.has(freq)) {
      throw makeBackupError(400, 'INVALID_SCHEDULE', 'frequency 必须为 daily、every3days 或 weekly');
    }
    next.frequency = freq;
  }

  if (patch.hour !== undefined) {
    const h = typeof patch.hour === 'boolean' || patch.hour === null || patch.hour === '' ? Number.NaN : Number(patch.hour);
    if (!Number.isInteger(h) || h < 0 || h > 23) {
      throw makeBackupError(400, 'INVALID_SCHEDULE', 'hour 必须为 0 到 23 之间的整数');
    }
    next.hour = h;
  }

  if (patch.retentionCount !== undefined) {
    const r =
      typeof patch.retentionCount === 'boolean' || patch.retentionCount === null || patch.retentionCount === ''
        ? Number.NaN
        : Number(patch.retentionCount);
    if (!Number.isInteger(r) || r < 1 || r > 30) {
      throw makeBackupError(400, 'INVALID_SCHEDULE', 'retentionCount 必须为 1 到 30 之间的整数');
    }
    next.retentionCount = r;
  }

  if (patch.lastAutoBackupAt !== undefined) {
    next.lastAutoBackupAt = String(patch.lastAutoBackupAt || '');
  }
  if (patch.lastAutoBackupStatus !== undefined) {
    next.lastAutoBackupStatus = String(patch.lastAutoBackupStatus || '');
  }
  if (patch.lastAutoBackupError !== undefined) {
    next.lastAutoBackupError = String(patch.lastAutoBackupError || '');
  }

  next.nextRunAt = computeNextRunAt(next, nowDate.getTime());

  db.db
    .prepare(
      `INSERT INTO settings (key, value_json) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`
    )
    .run(BACKUP_SCHEDULE_KEY, JSON.stringify(next));

  return next;
}

export function runBackupTick(db, { nowDate = new Date() } = {}) {
  const schedule = getBackupSchedule(db, nowDate);
  if (!isAutoBackupDue(schedule, nowDate.getTime())) {
    return { ok: true, skipped: true, schedule };
  }

  try {
    const snapshot = createSnapshot(db, {
      kind: 'auto',
      label: '自动定时快照',
      actor: 'scheduler',
      nowDate,
    });
    const updated = saveBackupSchedule(
      db,
      {
        lastAutoBackupAt: nowDate.toISOString(),
        lastAutoBackupStatus: 'ok',
        lastAutoBackupError: '',
      },
      nowDate
    );
    return { ok: true, skipped: false, snapshot, schedule: updated };
  } catch (err) {
    const updated = saveBackupSchedule(
      db,
      {
        lastAutoBackupAt: nowDate.toISOString(),
        lastAutoBackupStatus: 'error',
        lastAutoBackupError: String(err?.message || '自动备份失败').slice(0, 300),
      },
      nowDate
    );
    return { ok: false, skipped: false, error: err?.message || '自动备份失败', schedule: updated };
  }
}

export function startBackupScheduler(db, { intervalMs = 60 * 60 * 1000, isEnabled = null } = {}) {
  let stopped = false;
  let running = false;

  const timer = setInterval(() => {
    if (stopped || running) return;
    if (typeof isEnabled === 'function') {
      try {
        if (!isEnabled()) return;
      } catch {
        // ignore predicate error
      }
    }
    running = true;
    try {
      runBackupTick(db);
    } catch {
      // Never crash server event loop
    } finally {
      running = false;
    }
  }, Math.max(1000, Number(intervalMs) || 60 * 60 * 1000));

  timer.unref?.();

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

// =============================================================================
// Safe Preview & Validation
// =============================================================================

function unpackAndVerifySnapshotBuffer({ buffer, passphrase = '', requireDecryption = false }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', '备份文件内容为空');
  }
  const sha256 = sha256Hex(buffer);
  const sizeBytes = buffer.length;
  const encrypted = isEncryptedBackupBuffer(buffer);

  let gzipBuffer;
  let envelopeMeta = null;

  if (encrypted) {
    const { header } = parseEncryptedEnvelope(buffer);
    envelopeMeta = header.meta || null;
    const pass = typeof passphrase === 'string' ? passphrase : '';
    if (!pass) {
      if (requireDecryption) {
        throw makeBackupError(400, 'PASSPHRASE_REQUIRED', '该加密备份需要输入解密口令');
      }
      return {
        needsPassphrase: true,
        encrypted: true,
        sha256,
        sizeBytes,
        meta: envelopeMeta,
        manifest: null,
        entries: [],
        dbEntry: null,
      };
    }
    const decrypted = decryptBackupBuffer(buffer, pass);
    gzipBuffer = decrypted.gzipBuffer;
  } else {
    gzipBuffer = buffer;
  }

  let tarBuffer;
  try {
    tarBuffer = zlib.gunzipSync(gzipBuffer, { maxOutputLength: MAX_UNCOMPRESSED_TAR_BYTES });
  } catch {
    throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', '备份文件不是有效的 Gzip 压缩归档或已损坏');
  }

  const entries = unpackTar(tarBuffer);
  const manifestEntry = entries.find((e) => e.name === 'manifest.json');
  if (!manifestEntry) {
    throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', '备份归档缺少 manifest.json');
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestEntry.data.toString('utf8'));
  } catch {
    throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', '备份 manifest.json 格式损坏');
  }

  if (!manifest || typeof manifest !== 'object' || manifest.format !== BACKUP_FORMAT) {
    throw makeBackupError(400, 'UNSUPPORTED_BACKUP_FORMAT', `不支持的备份格式: ${manifest?.format || 'unknown'}`);
  }

  const dbEntry = entries.find((e) => e.name === 'db/homenet-hub.sqlite');
  if (!dbEntry) {
    throw makeBackupError(400, 'INVALID_BACKUP_ARCHIVE', '备份归档缺少 db/homenet-hub.sqlite');
  }

  if (dbEntry.data.length < 100 || !dbEntry.data.subarray(0, 16).equals(SQLITE_HEADER_MAGIC)) {
    throw makeBackupError(400, 'INVALID_BACKUP_DB', '备份中的 SQLite 数据库文件头无效');
  }

  const payloadEntries = entries.filter((e) => e.name !== 'manifest.json');
  if (typeof manifest.payloadSha256 === 'string' && manifest.payloadSha256.length === 64) {
    const actualPayloadSha = computePayloadSha256(payloadEntries);
    if (actualPayloadSha !== manifest.payloadSha256) {
      throw makeBackupError(400, 'INTEGRITY_CHECK_FAILED', '备份内容完整性校验失败（payloadSha256 不匹配）');
    }
  }

  return {
    needsPassphrase: false,
    encrypted,
    sha256,
    sizeBytes,
    meta: envelopeMeta,
    manifest,
    entries,
    dbEntry,
  };
}

export function previewBackupBuffer({ buffer, filename = '', passphrase = '' } = {}) {
  const parsed = unpackAndVerifySnapshotBuffer({
    buffer,
    passphrase,
    requireDecryption: false,
  });

  if (parsed.needsPassphrase) {
    return {
      ok: true,
      needsPassphrase: true,
      encrypted: true,
      sha256: parsed.sha256,
      sizeBytes: parsed.sizeBytes,
      filename: String(filename || ''),
      meta: parsed.meta,
      manifest: null,
      fileCount: 0,
    };
  }

  const fileCount = parsed.entries.filter((e) => e.name !== 'manifest.json').length;
  return {
    ok: true,
    needsPassphrase: false,
    encrypted: parsed.encrypted,
    sha256: parsed.sha256,
    sizeBytes: parsed.sizeBytes,
    filename: String(filename || ''),
    manifest: parsed.manifest,
    fileCount,
  };
}

export function previewSnapshotById({ db, snapshotId, passphrase = '' } = {}) {
  const { entry, filePath } = getSnapshotFile(db, snapshotId);
  const buffer = fs.readFileSync(filePath);
  return previewBackupBuffer({ buffer, filename: entry.filename, passphrase });
}

// =============================================================================
// Safe Restore with Staging Verification, Pre-Restore Snapshot & Rollback
// =============================================================================

function verifyStagedSqliteDatabase(stagedDbPath) {
  let checkDb;
  try {
    checkDb = new DatabaseSync(stagedDbPath, { readOnly: true });
    const rows = checkDb.prepare('PRAGMA quick_check;').all();
    const ok =
      Array.isArray(rows) &&
      rows.length === 1 &&
      String(Object.values(rows[0] || {})[0] || '').toLowerCase() === 'ok';
    if (!ok) {
      throw makeBackupError(400, 'INVALID_BACKUP_DB', 'SQLite quick_check 完整性检查未通过');
    }
    const tables = checkDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name);
    if (!tables.includes('settings') && !tables.includes('users')) {
      throw makeBackupError(400, 'INVALID_BACKUP_DB', '备份数据库缺少 Kuro Hub 核心表结构');
    }
  } catch (err) {
    if (err?.statusCode) throw err;
    throw makeBackupError(400, 'INVALID_BACKUP_DB', `备份数据库无法打开或已损坏: ${err?.message || err}`);
  } finally {
    try {
      checkDb?.close();
    } catch {
      // ignore
    }
  }
}

function writeStagedFileSafe(baseDir, relPath, data) {
  const safeRel = assertSafeArchivePath(relPath);
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, ...safeRel.split('/'));
  if (target !== resolvedBase && !target.startsWith(resolvedBase + path.sep)) {
    throw makeBackupError(400, 'BACKUP_UNSAFE_ENTRY', `非法恢复目标路径: ${relPath}`);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, data);
}

function moveDirSafe(src, dst) {
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try {
    fs.renameSync(src, dst);
    return true;
  } catch {
    // Fallback for cross-device / Windows handle quirks
    fs.cpSync(src, dst, { recursive: true, force: true });
    fs.rmSync(src, { recursive: true, force: true });
    return true;
  }
}

function reopenHubDatabase(db, dbPath) {
  if (typeof db.reopen === 'function') {
    db.reopen();
    return;
  }
  const reopened = new DatabaseSync(dbPath);
  reopened.exec('PRAGMA journal_mode = WAL;');
  reopened.exec('PRAGMA foreign_keys = ON;');
  reopened.exec('PRAGMA busy_timeout = 5000;');
  db.db = reopened;
  if (typeof db._initSchema === 'function') {
    db._initSchema();
  }
  if (typeof db._ensureDefaultSettings === 'function') {
    db._ensureDefaultSettings();
  }
}

function removeFileIfExists(p) {
  try {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  } catch {
    // ignore
  }
}

export function restoreFromBackup({
  db,
  buffer = null,
  snapshotId = '',
  filename = '',
  passphrase = '',
  actor = 'admin',
} = {}) {
  const dataDir = resolveDataDir(db);
  const dbPath = resolveDbPath(db);

  if (activeRestores.has(dataDir)) {
    throw makeBackupError(409, 'RESTORE_IN_PROGRESS', '已有恢复任务正在进行，请稍后再试');
  }
  activeRestores.add(dataDir);

  let stagingDir = '';
  let rollbackDir = '';

  try {
    // 1. Resolve source buffer
    let sourceBuffer = buffer;
    let sourceLabel = filename || snapshotId || 'upload';
    if (!sourceBuffer) {
      if (!snapshotId) {
        throw makeBackupError(400, 'MISSING_BACKUP_SOURCE', '请指定 snapshotId 或上传备份文件');
      }
      const found = getSnapshotFile(db, snapshotId);
      sourceBuffer = fs.readFileSync(found.filePath);
      sourceLabel = found.entry.id;
    }

    // 2. Decrypt & unpack & verify integrity
    const parsed = unpackAndVerifySnapshotBuffer({
      buffer: sourceBuffer,
      passphrase,
      requireDecryption: true,
    });
    const { manifest, entries, dbEntry } = parsed;

    // 3. Stage files & run SQLite read-only PRAGMA quick_check
    stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-restore-stage-'));
    const stagedDbPath = path.join(stagingDir, 'homenet-hub.sqlite');
    const stagedAttachmentsDir = path.join(stagingDir, 'personal-attachments');
    const stagedArtifactsDir = path.join(stagingDir, 'artifacts');
    fs.mkdirSync(stagedAttachmentsDir, { recursive: true });
    fs.mkdirSync(stagedArtifactsDir, { recursive: true });

    fs.writeFileSync(stagedDbPath, dbEntry.data);
    verifyStagedSqliteDatabase(stagedDbPath);

    for (const entry of entries) {
      if (entry.name.startsWith('files/personal-attachments/')) {
        const rel = entry.name.slice('files/personal-attachments/'.length);
        writeStagedFileSafe(stagedAttachmentsDir, rel, entry.data);
      } else if (entry.name.startsWith('files/artifacts/')) {
        const rel = entry.name.slice('files/artifacts/'.length);
        writeStagedFileSafe(stagedArtifactsDir, rel, entry.data);
      }
    }

    // 4. ALWAYS auto-create a pre_restore safety snapshot BEFORE touching live data
    const preRestoreSnapshot = createSnapshot(db, {
      kind: 'pre_restore',
      label: `恢复前自动保护 (${manifest.snapshotId || sourceLabel})`,
      actor,
    });

    // 5. Atomically replace live DB and file directories with full rollback on error
    rollbackDir = path.join(
      dataDir,
      `.restore-rollback-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
    );
    fs.mkdirSync(rollbackDir, { recursive: true });

    const liveAttachmentsDir = path.join(dataDir, 'personal-attachments');
    const liveArtifactsDir = path.join(dataDir, 'artifacts');
    const rollbackDbPath = path.join(rollbackDir, 'homenet-hub.sqlite');
    const rollbackWalPath = path.join(rollbackDir, 'homenet-hub.sqlite-wal');
    const rollbackShmPath = path.join(rollbackDir, 'homenet-hub.sqlite-shm');
    const rollbackAttachmentsDir = path.join(rollbackDir, 'personal-attachments');
    const rollbackArtifactsDir = path.join(rollbackDir, 'artifacts');

    let dbClosed = false;
    let dbSwapped = false;
    let attachmentsSwapped = false;
    let artifactsSwapped = false;

    try {
      try {
        db.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // ignore checkpoint errors
      }
      db.close();
      dbClosed = true;

      // Save old DB files into rollbackDir
      if (fs.existsSync(dbPath)) {
        fs.copyFileSync(dbPath, rollbackDbPath);
      }
      if (fs.existsSync(`${dbPath}-wal`)) {
        fs.copyFileSync(`${dbPath}-wal`, rollbackWalPath);
      }
      if (fs.existsSync(`${dbPath}-shm`)) {
        fs.copyFileSync(`${dbPath}-shm`, rollbackShmPath);
      }

      // Remove WAL/SHM and atomically replace main DB file
      removeFileIfExists(`${dbPath}-wal`);
      removeFileIfExists(`${dbPath}-shm`);
      const tempLiveDb = `${dbPath}.restoring.${process.pid}`;
      fs.copyFileSync(stagedDbPath, tempLiveDb);
      fs.renameSync(tempLiveDb, dbPath);
      dbSwapped = true;

      // Reopen live DB handle in place
      reopenHubDatabase(db, dbPath);
      dbClosed = false;

      // Swap personal-attachments/
      if (fs.existsSync(liveAttachmentsDir)) {
        moveDirSafe(liveAttachmentsDir, rollbackAttachmentsDir);
      }
      moveDirSafe(stagedAttachmentsDir, liveAttachmentsDir);
      attachmentsSwapped = true;

      // Swap artifacts/
      if (fs.existsSync(liveArtifactsDir)) {
        moveDirSafe(liveArtifactsDir, rollbackArtifactsDir);
      }
      moveDirSafe(stagedArtifactsDir, liveArtifactsDir);
      artifactsSwapped = true;
    } catch (swapErr) {
      // Best-effort full rollback
      try {
        if (artifactsSwapped) {
          fs.rmSync(liveArtifactsDir, { recursive: true, force: true });
          if (fs.existsSync(rollbackArtifactsDir)) {
            moveDirSafe(rollbackArtifactsDir, liveArtifactsDir);
          }
        }
        if (attachmentsSwapped) {
          fs.rmSync(liveAttachmentsDir, { recursive: true, force: true });
          if (fs.existsSync(rollbackAttachmentsDir)) {
            moveDirSafe(rollbackAttachmentsDir, liveAttachmentsDir);
          }
        }
        if (dbSwapped || dbClosed) {
          if (!dbClosed) {
            db.close();
          }
          removeFileIfExists(`${dbPath}-wal`);
          removeFileIfExists(`${dbPath}-shm`);
          if (fs.existsSync(rollbackDbPath)) {
            fs.copyFileSync(rollbackDbPath, dbPath);
          }
          if (fs.existsSync(rollbackWalPath)) {
            fs.copyFileSync(rollbackWalPath, `${dbPath}-wal`);
          }
          if (fs.existsSync(rollbackShmPath)) {
            fs.copyFileSync(rollbackShmPath, `${dbPath}-shm`);
          }
          reopenHubDatabase(db, dbPath);
        }
      } catch {
        // swallow secondary rollback error so primary error surfaces
      }
      throw makeBackupError(500, 'RESTORE_FAILED', `数据恢复失败，已回滚至原状态: ${swapErr?.message || swapErr}`);
    } finally {
      if (rollbackDir && fs.existsSync(rollbackDir)) {
        fs.rmSync(rollbackDir, { recursive: true, force: true });
      }
    }

    // 6. Write audit log into restored DB
    db.addAudit?.({
      actor,
      module: 'backup',
      action: 'restore',
      target: manifest.snapshotId || sourceLabel,
      detail: `Restored snapshot ${manifest.snapshotId || sourceLabel} (preRestore=${preRestoreSnapshot.id})`,
    });

    return {
      ok: true,
      restoredManifest: manifest,
      preRestoreSnapshot,
    };
  } finally {
    activeRestores.delete(dataDir);
    if (stagingDir && fs.existsSync(stagingDir)) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
  }
}
