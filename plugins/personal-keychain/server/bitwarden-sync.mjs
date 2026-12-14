/**
 * Personal Keychain — Native Self-Hosted Bitwarden / Vaultwarden Direct Sync Engine.
 *
 * Pure Node 24 implementation using ONLY `node:crypto`, `node:http`, `node:https`
 * (zero external dependencies).
 *
 * Strictly READ-ONLY upstream SSOT pull: never modifies or writes back to upstream
 * Bitwarden / Vaultwarden server.
 *
 * Cryptography spec implemented:
 *   - KDF 0: PBKDF2-SHA256 (email lowercase salt -> 32-byte Master Key)
 *   - KDF 1: Argon2id (SHA-256(lowercase email) 32-byte nonce, memory in MB * 1024 KiB -> 32-byte Master Key)
 *   - Master Password Hash: PBKDF2-SHA256(masterKey, password, 1 iter, 32B) -> Base64
 *   - Stretched Master Key: RFC 5869 HKDF-Expand-SHA256(masterKey, "enc"|"mac", 32B) (expand-only!)
 *   - CipherString Type 2 (AesCbc256_HmacSha256_B64): timingSafeEqual HMAC-SHA256 verification BEFORE AES-256-CBC decrypt
 *   - CipherString Type 0 (AesCbc256_B64): AES-256-CBC decrypt
 *   - Optional RSA-OAEP (Type 3/4/5/6) organization key unwrap via profile PrivateKey
 */

import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import {
  getSyncSourceConfig,
  getSyncSourceCredentialsInternal,
  recordSyncSourceResult,
  upsertSyncedItems,
  writeAuditLog,
} from './store.mjs';

const MAX_RESPONSE_BYTES = 50 * 1024 * 1024; // 50 MB vault ceiling
const DEFAULT_TIMEOUT_MS = 25_000;
const MAX_REDIRECTS = 3;

function makeSyncError(statusCode, message, code = 'BITWARDEN_SYNC_ERROR') {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

// ---------------------------------------------------------------------------
// 1. URL & Device Helpers
// ---------------------------------------------------------------------------

export function normalizeServerUrl(raw) {
  const trimmed = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw makeSyncError(400, '请填写 Bitwarden / Vaultwarden 服务器地址');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw makeSyncError(400, '服务器地址格式无效，请输入有效的 http:// 或 https:// 地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw makeSyncError(400, '服务器地址仅支持 http:// 或 https:// 协议');
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

/**
 * Deterministic UUIDv4-formatted device identifier derived from server + email,
 * preventing Vaultwarden from treating every sync as a brand-new device.
 */
export function buildStableDeviceId(serverUrl, email = '') {
  const digest = crypto
    .createHash('sha256')
    .update(`kurohub-bitwarden-device:${String(serverUrl || '').toLowerCase()}:${String(email || '').trim().toLowerCase()}`)
    .digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

// ---------------------------------------------------------------------------
// 2. Official Bitwarden Cryptography Primitives
// ---------------------------------------------------------------------------

/**
 * RFC 5869 HKDF-Expand with HMAC-SHA256 (expand-only; PRK is used directly without Extract).
 */
export function hkdfExpandSha256(prk, info, outputLen = 32) {
  const prkBuf = Buffer.isBuffer(prk) ? prk : Buffer.from(prk);
  const infoBuf = Buffer.isBuffer(info) ? info : Buffer.from(String(info ?? ''), 'utf8');
  const hashLen = 32;
  const blocks = Math.ceil(outputLen / hashLen);
  if (blocks <= 0 || blocks > 255) {
    throw new Error('HKDF-Expand output length out of range');
  }

  let prev = Buffer.alloc(0);
  const parts = [];
  for (let i = 1; i <= blocks; i += 1) {
    const hmac = crypto.createHmac('sha256', prkBuf);
    hmac.update(prev);
    hmac.update(infoBuf);
    hmac.update(Buffer.from([i]));
    prev = hmac.digest();
    parts.push(prev);
  }
  return Buffer.concat(parts).subarray(0, outputLen);
}

/**
 * Derive 32-byte Master Key per Bitwarden KDF spec:
 *   - kdf === 0: PBKDF2-SHA256(password, lowercase(email), iterations, 32)
 *   - kdf === 1: Argon2id(password, SHA256(lowercase(email)), passes=iterations, memory=kdfMemory*1024 KiB, parallelism)
 */
export function deriveMasterKey({
  email,
  password,
  kdf = 0,
  kdfIterations = 600000,
  kdfMemory = 64,
  kdfParallelism = 4,
} = {}) {
  const cleanEmail = String(email ?? '').trim().toLowerCase();
  const pwStr = String(password ?? '');
  if (!cleanEmail) {
    throw makeSyncError(400, '派生主密钥需要填写 Bitwarden 账号邮箱');
  }
  if (!pwStr) {
    throw makeSyncError(400, '派生主密钥需要填写 Bitwarden 主密码');
  }

  const kdfType = Number(kdf ?? 0);
  const pwBuf = Buffer.from(pwStr, 'utf8');

  if (kdfType === 0) {
    const iterations = Math.trunc(Number(kdfIterations) || 600000);
    if (!Number.isFinite(iterations) || iterations < 1000 || iterations > 2_000_000) {
      throw makeSyncError(400, `不支持的 PBKDF2 迭代次数：${kdfIterations}`);
    }
    return crypto.pbkdf2Sync(pwBuf, Buffer.from(cleanEmail, 'utf8'), iterations, 32, 'sha256');
  }

  if (kdfType === 1) {
    if (typeof crypto.argon2Sync !== 'function') {
      throw makeSyncError(500, '当前 Node 运行时不支持内置 Argon2id，请升级至 Node 24+');
    }
    const passes = Math.trunc(Number(kdfIterations) || 3);
    const memoryMb = Math.trunc(Number(kdfMemory) || 64);
    const parallelism = Math.trunc(Number(kdfParallelism) || 4);
    if (passes < 1 || passes > 32) {
      throw makeSyncError(400, `不支持的 Argon2id 迭代轮数：${kdfIterations}`);
    }
    if (memoryMb < 1 || memoryMb > 1024) {
      throw makeSyncError(400, `不支持的 Argon2id 内存参数：${kdfMemory} MB`);
    }
    if (parallelism < 1 || parallelism > 16) {
      throw makeSyncError(400, `不支持的 Argon2id 并行度：${kdfParallelism}`);
    }
    const nonce = crypto.createHash('sha256').update(cleanEmail, 'utf8').digest();
    return crypto.argon2Sync('argon2id', {
      message: pwBuf,
      nonce,
      passes,
      memory: memoryMb * 1024, // Bitwarden kdfMemory is MB; Node 24 argon2Sync expects KiB
      parallelism,
      tagLength: 32,
    });
  }

  throw makeSyncError(400, `暂不支持的 Bitwarden KDF 类型：${kdfType}`);
}

/**
 * Derive Base64 Master Password Hash sent to `/identity/connect/token` under password grant.
 */
export function deriveMasterPasswordHash(masterKey, password) {
  return crypto
    .pbkdf2Sync(masterKey, Buffer.from(String(password ?? ''), 'utf8'), 1, 32, 'sha256')
    .toString('base64');
}

/**
 * Stretch a 32-byte key into `{ encKey(32), macKey(32) }` via HKDF-Expand-SHA256.
 */
export function stretchKey(key32) {
  const buf = Buffer.isBuffer(key32) ? key32 : Buffer.from(key32);
  if (buf.length !== 32) {
    throw new Error(`Expected 32-byte key for stretching, got ${buf.length}`);
  }
  const encKey = hkdfExpandSha256(buf, Buffer.from('enc', 'utf8'), 32);
  const macKey = hkdfExpandSha256(buf, Buffer.from('mac', 'utf8'), 32);
  return { encKey, macKey };
}

/**
 * Parse a Bitwarden CipherString (`<type>.<iv>|<ct>[|<mac>]`).
 */
export function parseCipherString(cipherStr) {
  const raw = String(cipherStr ?? '').trim();
  if (!raw) return null;
  const dotIdx = raw.indexOf('.');
  let type = 0;
  let body = raw;
  if (dotIdx > 0) {
    const parsedType = Number(raw.slice(0, dotIdx));
    if (!Number.isInteger(parsedType)) {
      throw new Error('无效的 Bitwarden 密文类型前缀');
    }
    type = parsedType;
    body = raw.slice(dotIdx + 1);
  }
  const parts = body.split('|');
  return { type, parts };
}

/**
 * Decrypt a Bitwarden symmetric CipherString (Type 0 or Type 2) into a raw Buffer.
 * For Type 2 (`AesCbc256_HmacSha256_B64`), verifies HMAC-SHA256 via `timingSafeEqual`
 * BEFORE decrypting AES-256-CBC.
 */
export function decryptCipherStringToBuffer(cipherStr, keyPair) {
  const parsed = parseCipherString(cipherStr);
  if (!parsed) return Buffer.alloc(0);

  const { type, parts } = parsed;
  if (!keyPair || !Buffer.isBuffer(keyPair.encKey) || keyPair.encKey.length !== 32) {
    throw makeSyncError(500, '无效的 Bitwarden 对称解密密钥');
  }

  if (type === 2) {
    if (parts.length < 3) {
      throw makeSyncError(400, 'Bitwarden Type-2 密文格式不完整');
    }
    if (!Buffer.isBuffer(keyPair.macKey) || keyPair.macKey.length !== 32) {
      throw makeSyncError(500, '缺少 Type-2 密文所需的 MAC 密钥');
    }
    const iv = Buffer.from(parts[0], 'base64');
    const ct = Buffer.from(parts[1], 'base64');
    const mac = Buffer.from(parts[2], 'base64');
    if (iv.length !== 16 || mac.length !== 32) {
      throw makeSyncError(400, 'Bitwarden Type-2 密文 IV 或 MAC 长度异常');
    }

    const computedMac = crypto
      .createHmac('sha256', keyPair.macKey)
      .update(Buffer.concat([iv, ct]))
      .digest();
    if (!crypto.timingSafeEqual(computedMac, mac)) {
      throw makeSyncError(401, 'Bitwarden 密文校验失败（HMAC 不匹配），请确认主密码与账号邮箱是否正确');
    }

    const decipher = crypto.createDecipheriv('aes-256-cbc', keyPair.encKey, iv);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  }

  if (type === 0) {
    if (parts.length < 2) {
      throw makeSyncError(400, 'Bitwarden Type-0 密文格式不完整');
    }
    const iv = Buffer.from(parts[0], 'base64');
    const ct = Buffer.from(parts[1], 'base64');
    if (iv.length !== 16) {
      throw makeSyncError(400, 'Bitwarden Type-0 密文 IV 长度异常');
    }
    const decipher = crypto.createDecipheriv('aes-256-cbc', keyPair.encKey, iv);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  }

  throw makeSyncError(400, `暂不支持的 Bitwarden 对称密文类型：${type}`);
}

export function decryptCipherString(cipherStr, keyPair) {
  if (cipherStr === null || cipherStr === undefined || cipherStr === '') return '';
  return decryptCipherStringToBuffer(cipherStr, keyPair).toString('utf8');
}

/**
 * Encrypt plaintext string or Buffer into a Bitwarden CipherString (default Type 2).
 */
export function encryptCipherString(plaintextOrBuf, keyPair, type = 2) {
  const plainBuf = Buffer.isBuffer(plaintextOrBuf)
    ? plaintextOrBuf
    : Buffer.from(String(plaintextOrBuf ?? ''), 'utf8');
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', keyPair.encKey, iv);
  const ct = Buffer.concat([cipher.update(plainBuf), cipher.final()]);

  if (type === 0) {
    return `0.${iv.toString('base64')}|${ct.toString('base64')}`;
  }
  const mac = crypto
    .createHmac('sha256', keyPair.macKey)
    .update(Buffer.concat([iv, ct]))
    .digest();
  return `2.${iv.toString('base64')}|${ct.toString('base64')}|${mac.toString('base64')}`;
}

/**
 * Decrypt a protected symmetric key (`ProtectedSymmetricKey` / `profile.key` / `cipher.key`).
 * Accepts either 64-byte (`encKey || macKey`) or legacy 32-byte (stretched via HKDF-Expand).
 */
export function decryptProtectedSymmetricKey(protectedKeyStr, wrappingKeyPair) {
  const raw = decryptCipherStringToBuffer(protectedKeyStr, wrappingKeyPair);
  if (raw.length === 64) {
    return {
      encKey: Buffer.from(raw.subarray(0, 32)),
      macKey: Buffer.from(raw.subarray(32, 64)),
    };
  }
  if (raw.length === 32) {
    return stretchKey(raw);
  }
  throw makeSyncError(400, `Bitwarden 对称密钥解密后长度异常（${raw.length} 字节）`);
}

/**
 * Best-effort RSA-OAEP unwrap for Bitwarden organization symmetric keys (Type 3/4/5/6).
 */
function decryptRsaOrgKey(orgKeyCipherStr, privateKeyObj) {
  const parsed = parseCipherString(orgKeyCipherStr);
  if (!parsed || !privateKeyObj) return null;
  const { type, parts } = parsed;
  if (![3, 4, 5, 6].includes(type) || !parts[0]) return null;
  const ct = Buffer.from(parts[0], 'base64');
  const oaepHash = type === 3 || type === 5 ? 'sha256' : 'sha1';
  const raw = crypto.privateDecrypt(
    {
      key: privateKeyObj,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash,
    },
    ct
  );
  if (raw.length === 64) {
    return {
      encKey: Buffer.from(raw.subarray(0, 32)),
      macKey: Buffer.from(raw.subarray(32, 64)),
    };
  }
  if (raw.length === 32) {
    return stretchKey(raw);
  }
  return null;
}

// ---------------------------------------------------------------------------
// 3. Lightweight HTTP/HTTPS JSON Client (Scoped TLS Self-Signed Support)
// ---------------------------------------------------------------------------

function formatNetworkError(err, tlsInsecure) {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  if (
    /SELF_SIGNED|UNABLE_TO_VERIFY|CERT_|TLS|SSL|ERR_TLS/i.test(code) ||
    /self[- ]signed|certificate|unable to verify/i.test(msg)
  ) {
    return makeSyncError(
      502,
      tlsInsecure
        ? `TLS 握手失败：${msg || code}`
        : 'HTTPS 证书校验失败（常见于局域网自签名证书），请勾选「信任局域网自签名 TLS 证书」后重试'
    );
  }
  if (code === 'ECONNREFUSED') {
    return makeSyncError(502, '无法连接到 Bitwarden / Vaultwarden 服务器（连接被拒绝），请核对地址与端口');
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return makeSyncError(502, '无法解析 Bitwarden 服务器域名，请检查地址或局域网 DNS 配置');
  }
  if (code === 'ETIMEDOUT' || code === 'ABORT_ERR' || /timeout/i.test(msg)) {
    return makeSyncError(504, '连接 Bitwarden / Vaultwarden 服务器超时，请检查网络连通性');
  }
  return makeSyncError(502, `请求 Bitwarden 服务器失败：${msg || code || '未知网络错误'}`);
}

function httpRequestJson(
  urlStr,
  { method = 'GET', headers = {}, body = null, tlsInsecure = false, timeoutMs = DEFAULT_TIMEOUT_MS, redirectsLeft = MAX_REDIRECTS } = {}
) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      reject(makeSyncError(400, `无效的请求地址：${urlStr}`));
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const reqHeaders = {
      Accept: 'application/json',
      'User-Agent': 'KuroHub-PersonalKeychain/1.0',
      ...headers,
    };

    let bodyBuf = null;
    if (body !== null && body !== undefined) {
      bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
      if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
        reqHeaders['Content-Length'] = String(bodyBuf.length);
      }
    }

    const options = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method,
      headers: reqHeaders,
      timeout: timeoutMs,
      ...(isHttps && tlsInsecure ? { rejectUnauthorized: false } : {}),
    };

    const req = transport.request(options, (res) => {
      const status = Number(res.statusCode || 0);
      const location = res.headers.location;
      if ([301, 302, 307, 308].includes(status) && location && redirectsLeft > 0) {
        res.resume();
        const nextUrl = new URL(location, urlStr).toString();
        const nextMethod = status === 307 || status === 308 ? method : 'GET';
        const nextBody = nextMethod === method ? body : null;
        httpRequestJson(nextUrl, {
          method: nextMethod,
          headers,
          body: nextBody,
          tlsInsecure,
          timeoutMs,
          redirectsLeft: redirectsLeft - 1,
        }).then(resolve, reject);
        return;
      }

      const chunks = [];
      let totalBytes = 0;
      res.on('data', (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          req.destroy(makeSyncError(413, 'Bitwarden 同步返回数据超过 50 MB 限制'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const rawText = Buffer.concat(chunks).toString('utf8');
        let data = null;
        if (rawText.trim()) {
          try {
            data = JSON.parse(rawText);
          } catch {
            data = null;
          }
        }
        resolve({ status, headers: res.headers, data, rawText });
      });
      res.on('error', (err) => reject(formatNetworkError(err, tlsInsecure)));
    });

    req.on('timeout', () => {
      req.destroy(makeSyncError(504, '请求 Bitwarden 服务器超时'));
    });
    req.on('error', (err) => {
      if (err?.statusCode) reject(err);
      else reject(formatNetworkError(err, tlsInsecure));
    });

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// 4. Bitwarden / Vaultwarden Protocol Steps (Prelogin -> Token -> Sync)
// ---------------------------------------------------------------------------

function extractKdfParams(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const rawKdf = obj.kdf ?? obj.Kdf;
  const rawIter = obj.kdfIterations ?? obj.KdfIterations;
  const rawMem = obj.kdfMemory ?? obj.KdfMemory;
  const rawPar = obj.kdfParallelism ?? obj.KdfParallelism;
  if (rawKdf === undefined && rawIter === undefined) return null;
  const kdf = Number(rawKdf ?? 0);
  return {
    kdf,
    kdfIterations: Number(rawIter ?? (kdf === 1 ? 3 : 600000)),
    kdfMemory: rawMem !== undefined && rawMem !== null ? Number(rawMem) : 64,
    kdfParallelism: rawPar !== undefined && rawPar !== null ? Number(rawPar) : 4,
  };
}

function formatKdfLabel(kdfParams) {
  if (!kdfParams) return 'PBKDF2-SHA256';
  if (Number(kdfParams.kdf) === 1) {
    return `Argon2id (${kdfParams.kdfIterations} passes · ${kdfParams.kdfMemory} MB · p=${kdfParams.kdfParallelism})`;
  }
  return `PBKDF2-SHA256 (${kdfParams.kdfIterations} 次迭代)`;
}

async function fetchPrelogin(serverUrl, email, tlsInsecure) {
  const payload = JSON.stringify({ email: String(email || '').trim() });
  const headers = { 'Content-Type': 'application/json' };
  let res = await httpRequestJson(`${serverUrl}/api/accounts/prelogin`, {
    method: 'POST',
    headers,
    body: payload,
    tlsInsecure,
  });
  if (res.status === 404) {
    res = await httpRequestJson(`${serverUrl}/identity/accounts/prelogin`, {
      method: 'POST',
      headers,
      body: payload,
      tlsInsecure,
    });
  }
  if (res.status < 200 || res.status >= 300 || !res.data) {
    const detail = res.data?.Message || res.data?.message || res.data?.error || `HTTP ${res.status}`;
    throw makeSyncError(502, `Prelogin 预登录失败（${detail}），请检查服务器地址与账号邮箱`);
  }
  const params = extractKdfParams(res.data);
  if (!params) {
    throw makeSyncError(502, 'Prelogin 响应缺少 KDF 参数，目标可能不是有效的 Bitwarden / Vaultwarden 服务');
  }
  return params;
}

async function authenticateToken({
  serverUrl,
  authMode,
  email,
  masterPassword,
  clientId,
  clientSecret,
  totpCode = '',
  tlsInsecure = false,
  preloginParams = null,
}) {
  const mode = String(authMode || 'api_key').trim().toLowerCase();
  const deviceId = buildStableDeviceId(serverUrl, email || clientId);
  const form = new URLSearchParams();
  let resolvedPrelogin = preloginParams;
  let derivedMasterKey = null;

  if (mode === 'api_key') {
    const cid = String(clientId ?? '').trim();
    const csec = String(clientSecret ?? '').trim();
    if (!cid || !csec) {
      throw makeSyncError(400, 'API Key 模式需要填写 Client ID 和 Client Secret');
    }
    form.set('grant_type', 'client_credentials');
    form.set('scope', 'api');
    form.set('client_id', cid);
    form.set('client_secret', csec);
    form.set('device_type', '21');
    form.set('device_identifier', deviceId);
    form.set('device_name', 'KuroHub');
  } else if (mode === 'password') {
    const cleanEmail = String(email ?? '').trim();
    if (!cleanEmail || !masterPassword) {
      throw makeSyncError(400, '邮箱密码模式需要填写账号邮箱和主密码');
    }
    if (!resolvedPrelogin) {
      resolvedPrelogin = await fetchPrelogin(serverUrl, cleanEmail, tlsInsecure);
    }
    derivedMasterKey = deriveMasterKey({
      email: cleanEmail,
      password: masterPassword,
      ...resolvedPrelogin,
    });
    const masterPasswordHash = deriveMasterPasswordHash(derivedMasterKey, masterPassword);

    form.set('grant_type', 'password');
    form.set('username', cleanEmail);
    form.set('password', masterPasswordHash);
    form.set('scope', 'api offline_access');
    form.set('client_id', 'web');
    form.set('deviceType', '21');
    form.set('deviceIdentifier', deviceId);
    form.set('deviceName', 'KuroHub');

    const cleanTotp = String(totpCode ?? '').replace(/\s+/g, '');
    if (cleanTotp) {
      form.set('twoFactorToken', cleanTotp);
      form.set('twoFactorProvider', '0');
      form.set('twoFactorRemember', '1');
    }
  } else {
    throw makeSyncError(400, `不支持的登录方式：${authMode}`);
  }

  const tokenRes = await httpRequestJson(`${serverUrl}/identity/connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    tlsInsecure,
  });

  const data = tokenRes.data || {};
  const hasTwoFactor =
    Array.isArray(data.TwoFactorProviders) ||
    Array.isArray(data.twoFactorProviders) ||
    Boolean(data.TwoFactorProviders2 || data.twoFactorProviders2) ||
    /two[- ]?factor/i.test(String(data.error_description || data.ErrorModel?.Message || ''));

  if (hasTwoFactor) {
    throw makeSyncError(
      400,
      '该 Bitwarden 账号开启了两步验证 (2FA)，建议改用「API Key + 主密码」方式免 2FA 同步，或在下方填写当前 6 位 TOTP 验证码。',
      'BITWARDEN_2FA_REQUIRED'
    );
  }

  if (tokenRes.status < 200 || tokenRes.status >= 300 || !data.access_token) {
    const rawDetail =
      data.ErrorModel?.Message ||
      data.error_description ||
      data.error ||
      data.message ||
      `HTTP ${tokenRes.status}`;
    if (mode === 'api_key' && (tokenRes.status === 400 || tokenRes.status === 401)) {
      throw makeSyncError(401, `API Key 认证失败（${rawDetail}），请核对 Client ID 与 Client Secret`);
    }
    if (tokenRes.status === 400 || tokenRes.status === 401) {
      throw makeSyncError(401, `Bitwarden 登录认证失败（${rawDetail}），请核对账号、主密码或验证码`);
    }
    throw makeSyncError(502, `Bitwarden 认证接口异常（${rawDetail}）`);
  }

  return {
    accessToken: String(data.access_token),
    protectedKeyFromToken: String(data.Key || data.key || ''),
    kdfFromToken: extractKdfParams(data),
    preloginParams: resolvedPrelogin,
    masterKey: derivedMasterKey,
  };
}

async function fetchSyncPayload(serverUrl, accessToken, tlsInsecure) {
  const res = await httpRequestJson(`${serverUrl}/api/sync?excludeDomains=true`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
    tlsInsecure,
  });
  if (res.status === 401) {
    throw makeSyncError(401, 'Bitwarden 访问令牌无效或已过期');
  }
  if (res.status < 200 || res.status >= 300 || !res.data) {
    const detail = res.data?.Message || res.data?.message || `HTTP ${res.status}`;
    throw makeSyncError(502, `拉取 Bitwarden 同步数据失败（${detail}）`);
  }
  return res.data;
}

// ---------------------------------------------------------------------------
// 5. Cipher Decryption & Mapping to Personal Keychain Schema
// ---------------------------------------------------------------------------

function inferBitwardenCategory(cipherType, { title = '', siteUrl = '', notes = '' } = {}) {
  const t = Number(cipherType);
  if (t === 5) return 'ssh'; // Bitwarden SSH Key type
  if (t === 1) {
    // Login
    const urlLower = String(siteUrl || '').trim().toLowerCase();
    if (/^(?:ssh|sftp):\/\//.test(urlLower) || /\bssh\b/i.test(title) || /\bssh\b/i.test(urlLower)) {
      return 'ssh';
    }
    return 'login';
  }
  if (t === 2) {
    // Secure Note
    const hay = `${title}\n${notes}`;
    if (/\b(?:api|token|secret|key|pat|bearer|access[_ -]?key|webhook)\b/i.test(hay) || /令牌|密钥/.test(hay)) {
      return 'api_token';
    }
    return 'license_recovery';
  }
  // Type 3 (Card), Type 4 (Identity), etc.
  return 'other';
}

function decryptOptional(cipherStr, keyPair) {
  if (!cipherStr || typeof cipherStr !== 'string') return '';
  return decryptCipherString(cipherStr, keyPair);
}

function buildOrgKeyMap(profile, userSymKey) {
  const orgKeyMap = new Map();
  const privateKeyEnc = profile?.PrivateKey || profile?.privateKey || '';
  const orgs = profile?.Organizations || profile?.organizations;
  if (!privateKeyEnc || !Array.isArray(orgs) || orgs.length === 0) {
    return orgKeyMap;
  }

  let privateKeyObj = null;
  try {
    const privKeyDer = decryptCipherStringToBuffer(privateKeyEnc, userSymKey);
    privateKeyObj = crypto.createPrivateKey({ key: privKeyDer, format: 'der', type: 'pkcs8' });
  } catch {
    return orgKeyMap;
  }

  for (const org of orgs) {
    const orgId = String(org?.Id || org?.id || '').trim();
    const orgKeyEnc = org?.Key || org?.key || '';
    if (!orgId || !orgKeyEnc) continue;
    try {
      const unwrapped = decryptRsaOrgKey(orgKeyEnc, privateKeyObj);
      if (unwrapped) orgKeyMap.set(orgId, unwrapped);
    } catch {
      // Skip undecryptable org key gracefully
    }
  }
  return orgKeyMap;
}

function mapDecryptedCipher(cipher, keyPair, folderMap) {
  const externalId = String(cipher?.Id || cipher?.id || '').trim();
  const cipherType = Number(cipher?.Type ?? cipher?.type ?? 1);
  const folderId = String(cipher?.FolderId || cipher?.folderId || '').trim();
  const folderName = folderId ? folderMap.get(folderId) || '' : '';

  const title = decryptOptional(cipher?.Name ?? cipher?.name, keyPair).trim() || '未命名 Bitwarden 条目';
  const notes = decryptOptional(cipher?.Notes ?? cipher?.notes, keyPair);

  let siteUrl = '';
  let username = '';
  let secret = '';
  let secondarySecret = '';
  const customFields = [];

  if (cipherType === 1) {
    const login = cipher?.Login || cipher?.login || {};
    username = decryptOptional(login.Username ?? login.username, keyPair).trim();
    secret = decryptOptional(login.Password ?? login.password, keyPair);
    secondarySecret = decryptOptional(login.Totp ?? login.totp, keyPair);

    const rawUris = Array.isArray(login.Uris) ? login.Uris : Array.isArray(login.uris) ? login.uris : [];
    const decUris = [];
    for (const u of rawUris) {
      const val = decryptOptional(u?.Uri ?? u?.uri, keyPair).trim();
      if (val) decUris.push(val);
    }
    if (decUris.length > 0) {
      siteUrl = decUris[0];
      for (let i = 1; i < decUris.length; i += 1) {
        customFields.push({ label: `关联地址 ${i + 1}`, value: decUris[i], sensitive: false });
      }
    }
  } else if (cipherType === 3) {
    const card = cipher?.Card || cipher?.card || {};
    username = decryptOptional(card.CardholderName ?? card.cardholderName, keyPair).trim();
    secret = decryptOptional(card.Number ?? card.number, keyPair);
    secondarySecret = decryptOptional(card.Code ?? card.code, keyPair);
    const brand = decryptOptional(card.Brand ?? card.brand, keyPair).trim();
    const expMonth = decryptOptional(card.ExpMonth ?? card.expMonth, keyPair).trim();
    const expYear = decryptOptional(card.ExpYear ?? card.expYear, keyPair).trim();
    if (brand) customFields.push({ label: '卡组织', value: brand, sensitive: false });
    if (expMonth || expYear) {
      customFields.push({
        label: '有效期',
        value: [expMonth, expYear].filter(Boolean).join('/'),
        sensitive: false,
      });
    }
  } else if (cipherType === 4) {
    const ident = cipher?.Identity || cipher?.identity || {};
    const identUser = decryptOptional(ident.Username ?? ident.username, keyPair).trim();
    const identEmail = decryptOptional(ident.Email ?? ident.email, keyPair).trim();
    const fullName = [
      decryptOptional(ident.FirstName ?? ident.firstName, keyPair).trim(),
      decryptOptional(ident.MiddleName ?? ident.middleName, keyPair).trim(),
      decryptOptional(ident.LastName ?? ident.lastName, keyPair).trim(),
    ]
      .filter(Boolean)
      .join(' ');
    const phone = decryptOptional(ident.Phone ?? ident.phone, keyPair).trim();
    const company = decryptOptional(ident.Company ?? ident.company, keyPair).trim();

    username = identUser || identEmail || fullName;
    if (fullName && fullName !== username) customFields.push({ label: '姓名', value: fullName, sensitive: false });
    if (identEmail && identEmail !== username) customFields.push({ label: '邮箱', value: identEmail, sensitive: false });
    if (phone) customFields.push({ label: '电话', value: phone, sensitive: false });
    if (company) customFields.push({ label: '公司', value: company, sensitive: false });
  } else if (cipherType === 5) {
    const ssh = cipher?.SshKey || cipher?.sshKey || {};
    secret = decryptOptional(ssh.PrivateKey ?? ssh.privateKey, keyPair);
    secondarySecret = decryptOptional(ssh.PublicKey ?? ssh.publicKey, keyPair);
    const fingerprint = decryptOptional(ssh.KeyFingerprint ?? ssh.keyFingerprint, keyPair).trim();
    if (fingerprint) customFields.push({ label: 'SSH 指纹', value: fingerprint, sensitive: false });
  }

  const rawFields = Array.isArray(cipher?.Fields)
    ? cipher.Fields
    : Array.isArray(cipher?.fields)
      ? cipher.fields
      : [];
  for (const f of rawFields) {
    const label = decryptOptional(f?.Name ?? f?.name, keyPair).trim();
    const value = decryptOptional(f?.Value ?? f?.value, keyPair);
    const fType = Number(f?.Type ?? f?.type ?? 0);
    if (!label && !value) continue;
    customFields.push({
      label: label || '自定义字段',
      value,
      sensitive: fType === 1,
    });
  }

  const tags = [];
  if (folderName) tags.push(folderName);
  tags.push('Bitwarden');

  const category = inferBitwardenCategory(cipherType, { title, siteUrl, notes });

  return {
    externalSource: 'bitwarden',
    externalId,
    title,
    category,
    siteUrl,
    username,
    secret,
    secondarySecret,
    notes,
    customFields,
    tags,
    favorite: Boolean(cipher?.Favorite ?? cipher?.favorite),
  };
}

// ---------------------------------------------------------------------------
// 6. Core Session & Vault Pull Pipeline
// ---------------------------------------------------------------------------

async function connectAndDecryptVault(config = {}) {
  const startedAt = Date.now();
  const serverUrl = normalizeServerUrl(config.serverUrl);
  const authMode = String(config.authMode || 'api_key').trim().toLowerCase();
  const tlsInsecure = Boolean(config.tlsInsecure);
  const masterPassword = String(config.masterPassword ?? '');
  const inputEmail = String(config.email ?? '').trim();

  if (!masterPassword) {
    throw makeSyncError(400, '需要填写 Bitwarden 主密码以在本地解密加密保险库');
  }

  const auth = await authenticateToken({
    serverUrl,
    authMode,
    email: inputEmail,
    masterPassword,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    totpCode: config.totpCode,
    tlsInsecure,
  });

  const syncData = await fetchSyncPayload(serverUrl, auth.accessToken, tlsInsecure);
  const profile = syncData.Profile || syncData.profile || {};
  const resolvedEmail = inputEmail || String(profile.Email || profile.email || '').trim();
  if (!resolvedEmail) {
    throw makeSyncError(400, '无法从配置或 Bitwarden 账号资料中确定邮箱地址，请手动填写账号邮箱');
  }

  let kdfParams = auth.preloginParams || auth.kdfFromToken || extractKdfParams(syncData) || extractKdfParams(profile);
  if (!kdfParams) {
    kdfParams = await fetchPrelogin(serverUrl, resolvedEmail, tlsInsecure);
  }

  const masterKey =
    auth.masterKey ||
    deriveMasterKey({
      email: resolvedEmail,
      password: masterPassword,
      ...kdfParams,
    });
  const stretchedMasterKey = stretchKey(masterKey);

  const protectedKey = auth.protectedKeyFromToken || String(profile.Key || profile.key || '').trim();
  if (!protectedKey) {
    throw makeSyncError(502, 'Bitwarden 响应中未找到加密对称密钥（ProtectedSymmetricKey）');
  }

  const userSymKey = decryptProtectedSymmetricKey(protectedKey, stretchedMasterKey);
  const orgKeyMap = buildOrgKeyMap(profile, userSymKey);

  // Decrypt Folders
  const rawFolders = Array.isArray(syncData.Folders)
    ? syncData.Folders
    : Array.isArray(syncData.folders)
      ? syncData.folders
      : [];
  const folderMap = new Map();
  for (const folder of rawFolders) {
    const fid = String(folder?.Id || folder?.id || '').trim();
    const fnameEnc = folder?.Name || folder?.name || '';
    if (!fid || !fnameEnc) continue;
    try {
      const fname = decryptCipherString(fnameEnc, userSymKey).trim();
      if (fname) folderMap.set(fid, fname);
    } catch {
      // Skip malformed folder name
    }
  }

  const rawCiphers = Array.isArray(syncData.Ciphers)
    ? syncData.Ciphers
    : Array.isArray(syncData.ciphers)
      ? syncData.ciphers
      : [];

  return {
    serverUrl,
    email: resolvedEmail,
    kdfParams,
    kdfLabel: formatKdfLabel(kdfParams),
    userSymKey,
    orgKeyMap,
    folderMap,
    rawCiphers,
    latencyMs: Math.max(1, Date.now() - startedAt),
  };
}

/**
 * Test Bitwarden / Vaultwarden connection, authentication, and Master Key decryption.
 * Returns metadata counts only (zero plaintext secrets).
 */
export async function testBitwardenConnection(config = {}) {
  const session = await connectAndDecryptVault(config);

  let activeCipherCount = 0;
  let skippedOrgCount = 0;
  let skippedTrashedCount = 0;

  for (const cipher of session.rawCiphers) {
    const deleted = cipher?.DeletedDate ?? cipher?.deletedDate;
    if (deleted) {
      skippedTrashedCount += 1;
      continue;
    }
    const orgId = String(cipher?.OrganizationId || cipher?.organizationId || '').trim();
    if (orgId && !session.orgKeyMap.has(orgId)) {
      skippedOrgCount += 1;
      continue;
    }
    activeCipherCount += 1;
  }

  return {
    ok: true,
    email: session.email,
    kdfLabel: session.kdfLabel,
    cipherCount: activeCipherCount,
    folderCount: session.folderMap.size,
    skippedOrgCount,
    skippedTrashedCount,
    latencyMs: session.latencyMs,
  };
}

/**
 * Pull and decrypt all accessible Bitwarden / Vaultwarden ciphers into Personal Keychain item payloads.
 */
export async function pullBitwardenVault(config = {}) {
  const session = await connectAndDecryptVault(config);

  const items = [];
  let skippedTrashedCount = 0;
  let skippedOrgCount = 0;
  let skippedErrorCount = 0;

  for (const cipher of session.rawCiphers) {
    const deleted = cipher?.DeletedDate ?? cipher?.deletedDate;
    if (deleted) {
      skippedTrashedCount += 1;
      continue;
    }

    const externalId = String(cipher?.Id || cipher?.id || '').trim();
    if (!externalId) {
      skippedErrorCount += 1;
      continue;
    }

    const orgId = String(cipher?.OrganizationId || cipher?.organizationId || '').trim();
    let baseKey = session.userSymKey;
    if (orgId) {
      const orgKey = session.orgKeyMap.get(orgId);
      if (!orgKey) {
        skippedOrgCount += 1;
        continue;
      }
      baseKey = orgKey;
    }

    try {
      // Support optional per-cipher encryption key (Bitwarden 2023+ Cipher.Key)
      const cipherKeyEnc = cipher?.Key || cipher?.key || '';
      const effectiveKey = cipherKeyEnc
        ? decryptProtectedSymmetricKey(cipherKeyEnc, baseKey)
        : baseKey;
      const mapped = mapDecryptedCipher(cipher, effectiveKey, session.folderMap);
      items.push(mapped);
    } catch {
      if (orgId) skippedOrgCount += 1;
      else skippedErrorCount += 1;
    }
  }

  return {
    ok: true,
    email: session.email,
    kdfLabel: session.kdfLabel,
    folderCount: session.folderMap.size,
    totalUpstream: session.rawCiphers.length,
    skippedTrashedCount,
    skippedOrgCount,
    skippedErrorCount,
    latencyMs: session.latencyMs,
    items,
  };
}

/**
 * Merge runtime form overrides with saved encrypted sync credentials (never exposes secrets).
 */
function resolveEffectiveSyncConfig(pluginDb, masterKey, overrides = null) {
  const saved = getSyncSourceCredentialsInternal(pluginDb, masterKey, 'bitwarden');
  const row = saved.row;
  const creds = saved.credentials;
  const ov = overrides && typeof overrides === 'object' ? overrides : {};

  return {
    serverUrl:
      typeof ov.serverUrl === 'string' && ov.serverUrl.trim()
        ? ov.serverUrl.trim()
        : String(row?.server_url || ''),
    authMode:
      typeof ov.authMode === 'string' && ov.authMode.trim()
        ? ov.authMode.trim().toLowerCase()
        : String(row?.auth_mode || 'api_key'),
    email:
      typeof ov.email === 'string' && ov.email.trim()
        ? ov.email.trim()
        : String(row?.email || ''),
    tlsInsecure:
      ov.tlsInsecure !== undefined ? Boolean(ov.tlsInsecure) : Boolean(row?.tls_insecure),
    masterPassword:
      typeof ov.masterPassword === 'string' && ov.masterPassword.length > 0
        ? ov.masterPassword
        : creds.masterPassword,
    clientId:
      typeof ov.clientId === 'string' && ov.clientId.trim().length > 0
        ? ov.clientId.trim()
        : creds.clientId,
    clientSecret:
      typeof ov.clientSecret === 'string' && ov.clientSecret.trim().length > 0
        ? ov.clientSecret.trim()
        : creds.clientSecret,
    totpCode: typeof ov.totpCode === 'string' ? ov.totpCode.trim() : '',
    removeMissing: Boolean(ov.removeMissing),
  };
}

/**
 * Test connection using merged saved config + optional form overrides.
 */
export async function executeBitwardenTest({ pluginDb, masterKey, overrides = null } = {}) {
  const effective = resolveEffectiveSyncConfig(pluginDb, masterKey, overrides);
  return testBitwardenConnection(effective);
}

/**
 * Execute full read-only pull & idempotent upsert, updating sync status and writing audit log.
 * Used by both HTTP `POST /bitwarden/sync` and the background scheduled job.
 */
export async function executeBitwardenSync({ pluginDb, masterKey, actor = 'admin', overrides = null } = {}) {
  const effective = resolveEffectiveSyncConfig(pluginDb, masterKey, overrides);
  try {
    const pulled = await pullBitwardenVault(effective);
    const upserted = upsertSyncedItems(pluginDb, masterKey, pulled.items, {
      externalSource: 'bitwarden',
      actor,
      removeMissing: effective.removeMissing,
    });

    const skippedCount =
      upserted.skippedCount + pulled.skippedTrashedCount + pulled.skippedOrgCount + pulled.skippedErrorCount;
    const summaryPayload = {
      createdCount: upserted.createdCount,
      updatedCount: upserted.updatedCount,
      unchangedCount: upserted.unchangedCount,
      skippedCount,
      skippedOrgCount: pulled.skippedOrgCount,
      skippedTrashedCount: pulled.skippedTrashedCount,
      totalSynced: upserted.totalSynced,
      totalUpstream: pulled.totalUpstream,
      folderCount: pulled.folderCount,
      kdfLabel: pulled.kdfLabel,
      latencyMs: pulled.latencyMs,
    };

    recordSyncSourceResult(pluginDb, {
      id: 'bitwarden',
      status: 'ok',
      error: '',
      summary: summaryPayload,
      syncedAt: upserted.syncedAt,
    });

    writeAuditLog(pluginDb, {
      action: 'bitwarden_sync',
      actor,
      detail: `Bitwarden 单向拉取同步完成（新增 ${upserted.createdCount} · 更新 ${upserted.updatedCount} · 未变 ${upserted.unchangedCount} · 跳过 ${skippedCount} · 上游共 ${pulled.totalUpstream} 条）`,
    });

    const config = getSyncSourceConfig(pluginDb, masterKey, 'bitwarden');
    return {
      ok: true,
      ...summaryPayload,
      syncedAt: upserted.syncedAt,
      config,
    };
  } catch (err) {
    const errMsg = String(err?.message || 'Bitwarden 同步失败');
    recordSyncSourceResult(pluginDb, {
      id: 'bitwarden',
      status: 'error',
      error: errMsg,
      syncedAt: new Date().toISOString(),
    });
    writeAuditLog(pluginDb, {
      action: 'bitwarden_sync_error',
      actor,
      detail: `Bitwarden 同步失败：${errMsg.slice(0, 300)}`,
    });
    throw err;
  }
}
