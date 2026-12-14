/**
 * Personal Keychain — Zero-Plaintext In-Process MCP Tools.
 *
 * Security invariants:
 *   1. ZERO plaintext secrets are ever returned to AI models or tool outputs.
 *   2. NEVER put empty string "" inside any JSON Schema `enum` array.
 *   3. `keychain_propose_save` ONLY stages pending proposals for human approval.
 *   4. `keychain_broker_http` injects secrets strictly inside server memory with SSRF protection
 *      and scrubs all secret values from returned headers, body, and error messages.
 *   5. `keychain_request_lease` is restricted exclusively to the `guardian` role (max 120s TTL).
 */

import { assertSafeOutboundTargetUrl } from '../../../server/adapters/dsh.mjs';
import { extractDomain, getMasterKey, scrubSecretDeep, scrubSecretText } from './crypto.mjs';
import {
  createItemLease,
  createProposal,
  getItemDetail,
  getItemRawForBroker,
  searchItems,
  touchItemLastUsed,
  writeAuditLog,
} from './store.mjs';

const CATEGORY_ENUM = ['login', 'ssh', 'api_token', 'license_recovery', 'other'];
const HTTP_METHOD_ENUM = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'];
const INJECT_MODE_ENUM = ['bearer', 'basic', 'header'];
const PROPOSAL_ACTION_ENUM = ['create', 'update'];

const METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata',
  'fd00:ec2::254',
]);

function makeHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function isLoopbackHost(host) {
  const h = String(host || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '0.0.0.0') return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(h)) return true;
  if (/^::ffff:127(?:\.\d{1,3}){3}$/i.test(h)) return true;
  return false;
}

function isMetadataOrLinkLocalHost(host) {
  const h = String(host || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!h) return true;
  if (METADATA_HOSTS.has(h)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^::ffff:169\.254\.\d{1,3}\.\d{1,3}$/i.test(h)) return true;
  if (/^fe[89ab][0-9a-f]:/i.test(h)) return true;
  return false;
}

/**
 * Enforce SSRF policy for keychain_broker_http:
 * - Always block cloud metadata & link-local addresses (`169.254.169.254`, etc.)
 * - Block `127.0.0.1` / `localhost` / `::1` UNLESS the keychain item's configured `siteUrl`/`domain`
 *   explicitly matches the exact target hostname.
 * - Validate all other targets via `assertSafeOutboundTargetUrl`.
 */
function assertSafeBrokerUrl(rawUrl, itemRow) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw makeHttpError(400, '目标 URL 格式无效，必须以 http:// 或 https:// 开头');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw makeHttpError(400, '仅允许 http:// 或 https:// 协议的目标 URL');
  }

  const targetHost = String(parsed.hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!targetHost) {
    throw makeHttpError(400, '目标 URL 缺少有效主机名');
  }

  if (isMetadataOrLinkLocalHost(targetHost)) {
    throw makeHttpError(403, `SSRF 安全拦截：禁止访问云元数据或链路本地地址 (${targetHost})`);
  }

  if (isLoopbackHost(targetHost)) {
    const itemDomain = extractDomain(itemRow?.site_url || itemRow?.domain || '');
    if (!itemDomain || itemDomain !== targetHost) {
      throw makeHttpError(
        403,
        `SSRF 安全拦截：禁止访问本机回环地址 (${targetHost})，除非该条目的 siteUrl 明确绑定同一主机名`
      );
    }
    return parsed;
  }

  assertSafeOutboundTargetUrl(parsed.toString(), { allowPrivateLan: true });
  return parsed;
}

function resolveRole(callCtx) {
  return String(callCtx?.roleId || callCtx?.actorRole || 'chief').trim().toLowerCase() || 'chief';
}

function getRuntimeDbAndKey(callCtx) {
  const pluginDb = callCtx?.pluginDb || (typeof callCtx?.getPluginDb === 'function' ? callCtx.getPluginDb() : null);
  const baseDir = callCtx?.storage?.baseDir || '';
  if (!pluginDb || !baseDir) {
    throw makeHttpError(500, 'Personal Keychain 插件运行时隔离存储未就绪');
  }
  const masterKey = getMasterKey(baseDir);
  return { pluginDb, masterKey };
}

export function createKeychainMcpTools() {
  return [
    {
      name: 'keychain_search',
      legacyName: 'keychain_search',
      title: '搜索钥匙串元数据（零明文）',
      description:
        '按关键词、分类或标签检索个人钥匙串条目元数据（id、标题、域名、脱敏账号预览与标签），绝不返回任何密码或密钥明文。',
      riskLevel: 'read',
      approvalMode: 'auto',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '搜索关键词（匹配标题、域名、网址、脱敏账号或标签）',
          },
          category: {
            type: 'string',
            enum: CATEGORY_ENUM,
            description: '按条目分类筛选',
          },
          tag: {
            type: 'string',
            description: '按标签精确筛选',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 50,
            description: '最多返回条数，默认 20',
          },
        },
        additionalProperties: false,
      },
      async execute(args = {}, callCtx = {}) {
        const { pluginDb, masterKey } = getRuntimeDbAndKey(callCtx);
        const role = resolveRole(callCtx);
        const res = searchItems(pluginDb, masterKey, {
          q: args.query || '',
          category: args.category || '',
          tag: args.tag || '',
          limit: Math.min(50, Math.max(1, Number(args.limit) || 20)),
          allowUnfiltered: true,
        });

        writeAuditLog(pluginDb, {
          action: 'mcp_search',
          actor: `agent:${role}`,
          detail: `检索元数据（query=${String(args.query || '').slice(0, 60)}, category=${args.category || '*'}, matched=${res.totalMatched}）`,
        });

        return {
          ok: true,
          totalMatched: res.totalMatched,
          items: res.items.map((it) => ({
            id: it.id,
            title: it.title,
            category: it.category,
            siteUrl: it.siteUrl,
            domain: it.domain,
            usernamePreview: it.usernamePreview,
            tags: it.tags,
            pinned: it.pinned,
          })),
        };
      },
    },

    {
      name: 'keychain_get_meta',
      legacyName: 'keychain_get_meta',
      title: '读取钥匙串条目结构元数据（零明文）',
      description:
        '按 itemId 获取单个钥匙串条目的安全元数据、字段存在状态及自定义字段名称列表，绝不返回任何明文密码或密钥。',
      riskLevel: 'read',
      approvalMode: 'auto',
      inputSchema: {
        type: 'object',
        required: ['itemId'],
        properties: {
          itemId: {
            type: 'string',
            description: '钥匙串条目 ID（例如 kc_xxxx）',
          },
        },
        additionalProperties: false,
      },
      async execute(args = {}, callCtx = {}) {
        const { pluginDb, masterKey } = getRuntimeDbAndKey(callCtx);
        const role = resolveRole(callCtx);
        const itemId = String(args.itemId || '').trim();
        if (!itemId) {
          throw makeHttpError(400, '缺少 itemId 参数');
        }
        const detail = getItemDetail(pluginDb, masterKey, itemId);
        if (!detail) {
          throw makeHttpError(404, `未找到钥匙串条目: ${itemId}`);
        }

        writeAuditLog(pluginDb, {
          itemId: detail.id,
          itemTitle: detail.title,
          action: 'mcp_get_meta',
          actor: `agent:${role}`,
          detail: '读取条目结构元数据（零明文）',
        });

        return {
          ok: true,
          item: {
            id: detail.id,
            title: detail.title,
            category: detail.category,
            siteUrl: detail.siteUrl,
            domain: detail.domain,
            usernamePreview: detail.usernamePreview,
            hasSecret: detail.hasSecret,
            hasSecondarySecret: detail.hasSecondarySecret,
            hasNotes: detail.hasNotes,
            customFieldNames: detail.customFieldNames,
            customFieldsMeta: detail.customFieldsMeta,
            tags: detail.tags,
            pinned: detail.pinned,
            source: detail.source,
            createdAt: detail.createdAt,
            updatedAt: detail.updatedAt,
            lastUsedAt: detail.lastUsedAt,
          },
        };
      },
    },

    {
      name: 'keychain_propose_save',
      legacyName: 'keychain_propose_save',
      title: '提交钥匙串保存提案（待用户确认）',
      description:
        '加密暂存一条新增或更新钥匙串条目的提案，进入待确认队列，必须由用户在钥匙串页面批准后才会写入正式库。绝不直接覆盖已有凭据。',
      riskLevel: 'medium',
      approvalMode: 'auto',
      inputSchema: {
        type: 'object',
        required: ['title'],
        properties: {
          action: {
            type: 'string',
            enum: PROPOSAL_ACTION_ENUM,
            description: '提案类型：create（新增）或 update（更新）',
          },
          targetItemId: {
            type: 'string',
            description: '当 action 为 update 时必填的目标条目 ID',
          },
          title: {
            type: 'string',
            description: '条目标题',
          },
          category: {
            type: 'string',
            enum: CATEGORY_ENUM,
            description: '条目分类',
          },
          siteUrl: {
            type: 'string',
            description: '关联网址或服务端点',
          },
          username: {
            type: 'string',
            description: '账号/用户名（将加密暂存，不回显明文）',
          },
          secret: {
            type: 'string',
            description: '密码/密钥/Token（将加密暂存，不回显明文）',
          },
          secondarySecret: {
            type: 'string',
            description: '辅助密钥/TOTP/恢复码（可选，加密暂存）',
          },
          notes: {
            type: 'string',
            description: '备注说明（加密暂存）',
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: '标签列表',
          },
          reason: {
            type: 'string',
            description: '提交该提案的原因说明',
          },
        },
        additionalProperties: false,
      },
      async execute(args = {}, callCtx = {}) {
        const { pluginDb, masterKey } = getRuntimeDbAndKey(callCtx);
        const role = resolveRole(callCtx);
        const proposal = createProposal(pluginDb, masterKey, args, { requestedByRole: role });
        return {
          ok: true,
          status: 'pending_user_confirmation',
          message: '提案已加密暂存，请提醒用户前往「个人钥匙串」页面确认批准后生效。',
          proposal,
        };
      },
    },

    {
      name: 'keychain_broker_http',
      legacyName: 'keychain_broker_http',
      title: '零明文代理 HTTP 鉴权请求',
      description:
        '仅在服务端内存中解密指定钥匙串条目并注入 HTTP 鉴权头发起请求，强制执行 SSRF 校验并彻底擦除返回体、响应头与错误中的密钥明文。',
      riskLevel: 'high',
      approvalMode: 'ask',
      inputSchema: {
        type: 'object',
        required: ['itemId', 'url'],
        properties: {
          itemId: {
            type: 'string',
            description: '要使用的钥匙串条目 ID',
          },
          url: {
            type: 'string',
            description: '目标 HTTP(S) URL',
          },
          method: {
            type: 'string',
            enum: HTTP_METHOD_ENUM,
            description: 'HTTP 请求方法，默认 GET',
          },
          injectAs: {
            type: 'string',
            enum: INJECT_MODE_ENUM,
            description: '凭据注入方式：bearer / basic / header，默认 bearer',
          },
          headerName: {
            type: 'string',
            description: '当 injectAs 为 header 时使用的请求头名称，默认 X-API-Key',
          },
          headers: {
            type: 'object',
            description: '额外请求头（键值对）',
          },
          body: {
            type: 'string',
            description: '可选请求体字符串',
          },
        },
        additionalProperties: false,
      },
      async execute(args = {}, callCtx = {}) {
        const { pluginDb, masterKey } = getRuntimeDbAndKey(callCtx);
        const role = resolveRole(callCtx);
        const itemId = String(args.itemId || '').trim();
        if (!itemId) {
          throw makeHttpError(400, '缺少 itemId 参数');
        }

        const loaded = getItemRawForBroker(pluginDb, masterKey, itemId);
        if (!loaded) {
          throw makeHttpError(404, `未找到钥匙串条目: ${itemId}`);
        }

        const { row, payload } = loaded;
        const parsedUrl = assertSafeBrokerUrl(args.url, row);
        const method = HTTP_METHOD_ENUM.includes(String(args.method || 'GET').toUpperCase())
          ? String(args.method || 'GET').toUpperCase()
          : 'GET';
        const injectAs = INJECT_MODE_ENUM.includes(String(args.injectAs || 'bearer').toLowerCase())
          ? String(args.injectAs || 'bearer').toLowerCase()
          : 'bearer';

        const secretVal = payload.secret || '';
        const usernameVal = payload.username || '';
        if (!secretVal && injectAs !== 'basic') {
          throw makeHttpError(400, '该钥匙串条目未配置密钥/密码，无法执行代理注入');
        }

        const outHeaders = {};
        if (args.headers && typeof args.headers === 'object' && !Array.isArray(args.headers)) {
          for (const [k, v] of Object.entries(args.headers)) {
            const cleanK = String(k || '').trim();
            if (!cleanK || /^(?:host|content-length|authorization|proxy-authorization)$/i.test(cleanK)) continue;
            outHeaders[cleanK] = String(v ?? '');
          }
        }

        const secretsToScrub = [secretVal, payload.secondarySecret || ''].filter(Boolean);
        if (injectAs === 'bearer') {
          const authVal = `Bearer ${secretVal}`;
          outHeaders.Authorization = authVal;
          secretsToScrub.push(authVal);
        } else if (injectAs === 'basic') {
          const b64 = Buffer.from(`${usernameVal}:${secretVal}`, 'utf8').toString('base64');
          const authVal = `Basic ${b64}`;
          outHeaders.Authorization = authVal;
          secretsToScrub.push(b64, authVal);
        } else {
          const hdrName = String(args.headerName || 'X-API-Key')
            .trim()
            .replace(/[^A-Za-z0-9_-]/g, '');
          if (!hdrName) {
            throw makeHttpError(400, 'headerName 参数无效');
          }
          outHeaders[hdrName] = secretVal;
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        timer.unref?.();

        try {
          const fetchOpts = {
            method,
            headers: outHeaders,
            redirect: 'manual',
            signal: controller.signal,
          };
          if (args.body !== undefined && method !== 'GET' && method !== 'HEAD') {
            fetchOpts.body = String(args.body);
          }

          const resp = await fetch(parsedUrl.toString(), fetchOpts);
          const rawBody = await resp.text();
          const rawHeaders = {};
          resp.headers.forEach((v, k) => {
            rawHeaders[k] = v;
          });

          touchItemLastUsed(pluginDb, row.id);
          writeAuditLog(pluginDb, {
            itemId: row.id,
            itemTitle: row.title,
            action: 'mcp_broker_http',
            actor: `agent:${role}`,
            detail: `${method} ${parsedUrl.origin}${parsedUrl.pathname} (inject=${injectAs}, status=${resp.status})`,
          });

          const scrubbedHeaders = scrubSecretDeep(rawHeaders, secretsToScrub);
          const scrubbedBody = scrubSecretText(rawBody, secretsToScrub).slice(0, 6000);

          return {
            ok: resp.ok,
            status: resp.status,
            statusText: scrubSecretText(resp.statusText || '', secretsToScrub),
            url: `${parsedUrl.origin}${parsedUrl.pathname}`,
            injectAs,
            scrubbed: true,
            headers: scrubbedHeaders,
            body: scrubbedBody,
          };
        } catch (err) {
          const safeMsg = scrubSecretText(err?.message || String(err), secretsToScrub);
          writeAuditLog(pluginDb, {
            itemId: row.id,
            itemTitle: row.title,
            action: 'mcp_broker_http_error',
            actor: `agent:${role}`,
            detail: `${method} ${parsedUrl.origin}${parsedUrl.pathname} failed: ${safeMsg.slice(0, 180)}`,
          });
          throw makeHttpError(502, `代理请求失败: ${safeMsg}`);
        } finally {
          clearTimeout(timer);
        }
      },
    },

    {
      name: 'keychain_request_lease',
      legacyName: 'keychain_request_lease',
      title: '申请一次性短时凭据租约（仅限 guardian 角色）',
      description:
        '仅允许 guardian（安全守护者）角色为高敏运维场景申请最长 120 秒的一次性凭据租约句柄并记录审计，其他角色一律拒绝并引导使用 keychain_broker_http。',
      riskLevel: 'high',
      approvalMode: 'ask',
      inputSchema: {
        type: 'object',
        required: ['itemId', 'purpose'],
        properties: {
          itemId: {
            type: 'string',
            description: '钥匙串条目 ID',
          },
          purpose: {
            type: 'string',
            description: '明确的使用目的说明',
          },
          ttlSec: {
            type: 'integer',
            minimum: 10,
            maximum: 120,
            description: '租约有效期（秒），最大 120 秒，默认 60 秒',
          },
        },
        additionalProperties: false,
      },
      async execute(args = {}, callCtx = {}) {
        const { pluginDb, masterKey } = getRuntimeDbAndKey(callCtx);
        const role = resolveRole(callCtx);
        if (role !== 'guardian') {
          writeAuditLog(pluginDb, {
            itemId: String(args.itemId || ''),
            action: 'mcp_lease_denied',
            actor: `agent:${role}`,
            detail: `拒绝非 guardian 角色申请凭据租约`,
          });
          throw makeHttpError(
            403,
            `权限拒绝：仅 guardian 角色可申请临时凭据租约（当前角色：${role}）。请优先使用 keychain_broker_http 进行零明文代理调用，或转交 guardian 角色处理。`
          );
        }

        const itemId = String(args.itemId || '').trim();
        const purpose = String(args.purpose || '').trim();
        if (!itemId || !purpose) {
          throw makeHttpError(400, 'itemId 与 purpose 均为必填项');
        }

        const detail = getItemDetail(pluginDb, masterKey, itemId);
        if (!detail) {
          throw makeHttpError(404, `未找到钥匙串条目: ${itemId}`);
        }

        const lease = createItemLease(pluginDb, {
          itemId: detail.id,
          itemTitle: detail.title,
          roleId: role,
          purpose,
          ttlSec: args.ttlSec,
        });

        return {
          ok: true,
          lease,
          note: '该租约仅返回一次性哈希登记句柄，不含底层明文密码，有效期不超过 120 秒。',
        };
      },
    },
  ];
}
