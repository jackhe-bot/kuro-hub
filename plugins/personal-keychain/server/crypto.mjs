/**
 * Personal Keychain — Independent AES-256-GCM Encryption, PIN Hashing & Masking Utilities.
 *
 * Master key is stored in `<pluginStorage.baseDir>/.keychain.key` (32 random bytes hex, 0o600),
 * physically isolated from Agent Vault's `.vault.key` and Core SQLite.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { redactSecrets } from '../../../server/lib/secret-redaction.mjs';

const MASTER_KEY_CACHE = new Map();
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ENC_PREFIX = 'v1:';

/**
 * Resolve or lazily create the 32-byte AES-256 master key in `<baseDir>/.keychain.key`.
 */
export function getMasterKey(baseDir) {
  const resolvedDir = path.resolve(String(baseDir || ''));
  if (!resolvedDir) {
    throw new Error('Keychain master key requires a valid storage baseDir');
  }

  const cached = MASTER_KEY_CACHE.get(resolvedDir);
  if (cached && Buffer.isBuffer(cached) && cached.length === 32) {
    return cached;
  }

  fs.mkdirSync(resolvedDir, { recursive: true });
  const keyFilePath = path.join(resolvedDir, '.keychain.key');

  if (fs.existsSync(keyFilePath)) {
    const raw = fs.readFileSync(keyFilePath, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) {
      try {
        fs.chmodSync(keyFilePath, 0o600);
      } catch {
        // Windows / non-POSIX filesystems ignore chmod
      }
      const keyBuf = Buffer.from(raw, 'hex');
      MASTER_KEY_CACHE.set(resolvedDir, keyBuf);
      return keyBuf;
    }
  }

  const generatedHex = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(keyFilePath, `${generatedHex}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(keyFilePath, 0o600);
  } catch {
    // Windows / non-POSIX filesystems ignore chmod
  }
  const keyBuf = Buffer.from(generatedHex, 'hex');
  MASTER_KEY_CACHE.set(resolvedDir, keyBuf);
  return keyBuf;
}

export function clearMasterKeyCache(baseDir = '') {
  if (!baseDir) {
    MASTER_KEY_CACHE.clear();
    return;
  }
  MASTER_KEY_CACHE.delete(path.resolve(String(baseDir)));
}

/**
 * Encrypt any JSON-serializable object with AES-256-GCM (random 12-byte IV + 16-byte auth tag).
 */
export function encryptJson(masterKey, obj) {
  if (!Buffer.isBuffer(masterKey) || masterKey.length !== 32) {
    throw new Error('Invalid AES-256 master key buffer');
  }
  const plaintext = JSON.stringify(obj ?? {});
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${ciphertext.toString('base64')}`;
}

/**
 * Decrypt an AES-256-GCM envelope created by encryptJson().
 */
export function decryptJson(masterKey, encStr) {
  if (!Buffer.isBuffer(masterKey) || masterKey.length !== 32) {
    throw new Error('Invalid AES-256 master key buffer');
  }
  const raw = String(encStr ?? '').trim();
  if (!raw) return {};
  if (!raw.startsWith(ENC_PREFIX)) {
    throw new Error('钥匙串密文格式无效');
  }
  const parts = raw.slice(ENC_PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new Error('钥匙串密文结构损坏');
  }
  const [ivB64, tagB64, cipherB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(cipherB64, 'base64');
  if (iv.length !== 12 || authTag.length !== 16) {
    throw new Error('钥匙串密文元信息损坏');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return JSON.parse(decrypted, (key, value) => (DANGEROUS_KEYS.has(key) ? undefined : value));
}

/**
 * Validate PIN format: 4 to 64 printable characters (no ASCII control chars).
 */
export function validatePinFormat(rawPin) {
  if (typeof rawPin !== 'string') return false;
  if (rawPin.length < 4 || rawPin.length > 64) return false;
  if (/[\x00-\x1f\x7f]/.test(rawPin)) return false;
  return true;
}

/**
 * Hash a PIN with scrypt (64-byte derived key, 16-byte random salt).
 */
export function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return { salt, hash };
}

/**
 * Constant-time PIN verification via scrypt + timingSafeEqual.
 */
export function verifyPinHash(pin, salt, expectedHash) {
  if (typeof pin !== 'string' || !salt || !expectedHash) return false;
  try {
    const derived = crypto.scryptSync(pin, String(salt), 64);
    const expected = Buffer.from(String(expectedHash), 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

export function generateId(prefix = 'kc') {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

/**
 * Produce an anti-peep masked username preview:
 *   jackhe@example.com -> ja•••@example.com
 *   root               -> r••t
 *   ''                 -> ''
 */
export function maskUsername(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const atIdx = s.indexOf('@');
  if (atIdx > 0 && atIdx < s.length - 1) {
    const local = s.slice(0, atIdx);
    const domain = s.slice(atIdx + 1);
    if (local.length <= 1) return `•@${domain}`;
    if (local.length === 2) return `${local[0]}•••@${domain}`;
    return `${local.slice(0, 2)}•••@${domain}`;
  }
  if (s.length === 1) return '•';
  if (s.length === 2) return `${s[0]}•`;
  if (s.length <= 4) return `${s[0]}••${s.slice(-1)}`;
  return `${s.slice(0, 2)}•••${s.slice(-1)}`;
}

/**
 * Extract clean lowercase hostname from a URL or bare host string.
 */
export function extractDomain(urlOrHost) {
  const raw = String(urlOrHost ?? '').trim();
  if (!raw) return '';
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
    const u = new URL(withScheme);
    return String(u.hostname || '')
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.+$/, '');
  } catch {
    const cleaned = raw
      .replace(/^https?:\/\//i, '')
      .split(/[/?#]/)[0]
      .replace(/:\d+$/, '')
      .trim()
      .toLowerCase();
    return /^[a-z0-9._-]+$/i.test(cleaned) ? cleaned : '';
  }
}

/**
 * Scrub any known plaintext secret values + generic credential patterns from strings/objects.
 */
export function scrubSecretText(text, secrets = []) {
  let out = String(text ?? '');
  if (!out) return '';
  const list = [...new Set((Array.isArray(secrets) ? secrets : []).filter((s) => typeof s === 'string' && s.length >= 3))]
    .sort((a, b) => b.length - a.length);
  for (const sec of list) {
    if (out.includes(sec)) {
      out = out.replaceAll(sec, '[REDACTED:KEYCHAIN]');
    }
  }
  return redactSecrets(out);
}

export function scrubSecretDeep(value, secrets = [], depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') return scrubSecretText(value, secrets);
  if (Array.isArray(value)) return value.map((item) => scrubSecretDeep(item, secrets, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(k)) continue;
      if (/^(?:authorization|proxy-authorization|set-cookie|cookie|x-api-key|api-key)$/i.test(k)) {
        out[k] = '[REDACTED:KEYCHAIN]';
      } else {
        out[k] = scrubSecretDeep(v, secrets, depth + 1);
      }
    }
    return out;
  }
  return value;
}
