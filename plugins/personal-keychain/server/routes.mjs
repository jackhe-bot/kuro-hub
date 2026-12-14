/**
 * Personal Keychain — HTTP REST API Route Handler (`/api/personal/keychain/*`).
 *
 * Security model:
 *   - All routes require an authenticated Kuro Hub session (`ctx.user` or `ctx.auth`).
 *   - PIN lock endpoints (`/lock-status`, `/pin/*`) work while locked.
 *   - Every data endpoint requires an active unlocked session; otherwise returns HTTP 423
 *     with `{ ok: false, code: 'KEYCHAIN_LOCKED', error: ... }`.
 *   - List/summary/detail/import-preview/migrate-sources endpoints NEVER return plaintext secrets.
 */

import { readJsonBody, safeDecodeURIComponent, sendError, sendJson } from '../../../server/http-utils.mjs';
import { getMasterKey } from './crypto.mjs';
import { executeBitwardenSync, executeBitwardenTest } from './bitwarden-sync.mjs';
import {
  consumeStagedImportBatch,
  extractCredentialPayloadFromNote,
  inferCategory,
  inspectPersonalNoteForMigration,
  parseAndStageImport,
} from './importers.mjs';
import {
  approveProposal,
  changePin,
  createItem,
  deleteItem,
  deleteSyncSourceConfig,
  deriveSessionIdentity,
  ensureKeychainSchema,
  getItemDetail,
  getLockStatus,
  getSummary,
  getSyncSourceConfig,
  listAuditLogs,
  listProposals,
  lockSession,
  rejectProposal,
  revealItem,
  saveSyncSourceConfig,
  searchItems,
  setItemPinned,
  setupPin,
  unlockPin,
  updateItem,
  writeAuditLog,
} from './store.mjs';

const ROUTE_PREFIX = '/api/personal/keychain';
const MAX_IMPORT_BODY_BYTES = 12 * 1024 * 1024;

function mapVaultCategoryToKeychain(vaultCat = '', keyName = '', label = '', targetHost = '') {
  const c = String(vaultCat || '').trim().toLowerCase();
  if (c === 'ssh') return 'ssh';
  if (c === 'api_key' || c === 'token') return 'api_token';
  if (c === 'password') return 'login';
  return inferCategory({
    title: label || keyName,
    siteUrl: targetHost,
    rawCategory: c,
  });
}

function isSystemVaultKey(secretMeta) {
  const key = String(secretMeta?.keyName || '').trim().toLowerCase();
  const src = String(secretMeta?.source || '').trim().toLowerCase();
  if (src === 'system_config') return true;
  if (/^(?:model_gateway_|plugin[:_]|system_|kuro_internal_)/.test(key)) return true;
  return false;
}

export async function handleKeychainRoutes(ctx) {
  const { req, res, pathname, url, pluginCtx } = ctx;
  if (!pathname || (pathname !== ROUTE_PREFIX && !pathname.startsWith(`${ROUTE_PREFIX}/`))) {
    return false;
  }

  // Require authenticated admin session (also guarded in server/index.mjs)
  if (!ctx.user && !ctx.auth) {
    sendError(res, 401, 'Authentication required');
    return true;
  }

  const pluginDb = pluginCtx?.pluginDb;
  const baseDir = pluginCtx?.storage?.baseDir;
  if (!pluginDb || !baseDir) {
    sendError(res, 500, '个人钥匙串隔离数据库尚未初始化');
    return true;
  }

  ensureKeychainSchema(pluginDb);
  const masterKey = getMasterKey(baseDir);
  const { sessionKey, actor } = deriveSessionIdentity(ctx);
  const method = String(req.method || 'GET').toUpperCase();
  const subPath = pathname.slice(ROUTE_PREFIX.length) || '/';

  try {
    // -----------------------------------------------------------------------
    // 1. PIN Lock Endpoints (Accessible while locked)
    // -----------------------------------------------------------------------
    if (subPath === '/lock-status') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      sendJson(res, 200, getLockStatus(pluginDb, sessionKey));
      return true;
    }

    if (subPath === '/pin/setup') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const status = setupPin(pluginDb, sessionKey, actor, body);
      sendJson(res, 200, status);
      return true;
    }

    if (subPath === '/pin/unlock') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const status = unlockPin(pluginDb, sessionKey, actor, body);
      sendJson(res, 200, status);
      return true;
    }

    if (subPath === '/pin/lock') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const result = lockSession(pluginDb, sessionKey, actor);
      sendJson(res, 200, result);
      return true;
    }

    if (subPath === '/pin/change') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const status = changePin(pluginDb, sessionKey, actor, body);
      sendJson(res, 200, status);
      return true;
    }

    // -----------------------------------------------------------------------
    // 2. Mandatory Unlock Gate (HTTP 423 Locked)
    // -----------------------------------------------------------------------
    const lockState = getLockStatus(pluginDb, sessionKey, { touchSession: true });
    if (!lockState.unlocked) {
      sendJson(res, 423, {
        ok: false,
        code: 'KEYCHAIN_LOCKED',
        error: '个人钥匙串已锁定，请先输入二级密码解锁',
        pinConfigured: lockState.pinConfigured,
        lockedUntil: lockState.lockedUntil,
        remainingAttempts: lockState.remainingAttempts,
      });
      return true;
    }

    // -----------------------------------------------------------------------
    // 3. Anti-Peep Overview Summary
    // -----------------------------------------------------------------------
    if (subPath === '/summary') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      sendJson(res, 200, getSummary(pluginDb, masterKey));
      return true;
    }

    // -----------------------------------------------------------------------
    // 4. Items Search, Create, Detail, Update, Delete, Pin, Reveal, Audit
    // -----------------------------------------------------------------------
    if (subPath === '/items') {
      if (method === 'GET') {
        const sp = url?.searchParams || new URLSearchParams();
        const q = sp.get('q') || '';
        const category = sp.get('category') || '';
        const tag = sp.get('tag') || '';
        const pinnedOnly = ['1', 'true', 'yes'].includes(String(sp.get('pinnedOnly') || '').toLowerCase());
        const limit = Number(sp.get('limit') || 40);
        const result = searchItems(pluginDb, masterKey, { q, category, tag, pinnedOnly, limit });
        sendJson(res, 200, result);
        return true;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        const item = createItem(pluginDb, masterKey, body, { actor, source: 'manual' });
        sendJson(res, 201, { ok: true, item });
        return true;
      }
      sendError(res, 405, 'Method not allowed');
      return true;
    }

    const itemPinMatch = subPath.match(/^\/items\/([^/]+)\/pin$/);
    if (itemPinMatch) {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const itemId = safeDecodeURIComponent(itemPinMatch[1]).trim();
      const body = await readJsonBody(req);
      const item = setItemPinned(pluginDb, masterKey, itemId, Boolean(body.pinned), { actor });
      if (!item) {
        sendError(res, 404, '钥匙串条目不存在');
        return true;
      }
      sendJson(res, 200, { ok: true, item });
      return true;
    }

    const itemRevealMatch = subPath.match(/^\/items\/([^/]+)\/reveal$/);
    if (itemRevealMatch) {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const itemId = safeDecodeURIComponent(itemRevealMatch[1]).trim();
      const body = await readJsonBody(req);
      const result = revealItem(pluginDb, masterKey, itemId, {
        field: body.field || 'all',
        reason: body.reason || 'view',
        actor,
      });
      if (!result) {
        sendError(res, 404, '钥匙串条目不存在');
        return true;
      }
      sendJson(res, 200, result);
      return true;
    }

    const itemAuditMatch = subPath.match(/^\/items\/([^/]+)\/audit$/);
    if (itemAuditMatch) {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const itemId = safeDecodeURIComponent(itemAuditMatch[1]).trim();
      const sp = url?.searchParams || new URLSearchParams();
      const limit = Number(sp.get('limit') || 60);
      sendJson(res, 200, { ok: true, logs: listAuditLogs(pluginDb, { itemId, limit }) });
      return true;
    }

    const itemIdMatch = subPath.match(/^\/items\/([^/]+)$/);
    if (itemIdMatch) {
      const itemId = safeDecodeURIComponent(itemIdMatch[1]).trim();
      if (method === 'GET') {
        const item = getItemDetail(pluginDb, masterKey, itemId);
        if (!item) {
          sendError(res, 404, '钥匙串条目不存在');
          return true;
        }
        sendJson(res, 200, { ok: true, item });
        return true;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const item = updateItem(pluginDb, masterKey, itemId, body, { actor });
        if (!item) {
          sendError(res, 404, '钥匙串条目不存在');
          return true;
        }
        sendJson(res, 200, { ok: true, item });
        return true;
      }
      if (method === 'DELETE') {
        const deleted = deleteItem(pluginDb, itemId, { actor });
        if (!deleted) {
          sendError(res, 404, '钥匙串条目不存在');
          return true;
        }
        sendJson(res, 200, { ok: true, deleted: true, id: itemId });
        return true;
      }
      sendError(res, 405, 'Method not allowed');
      return true;
    }

    // -----------------------------------------------------------------------
    // 5. Global Audit Logs
    // -----------------------------------------------------------------------
    if (subPath === '/audit') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const sp = url?.searchParams || new URLSearchParams();
      const limit = Number(sp.get('limit') || 60);
      sendJson(res, 200, { ok: true, logs: listAuditLogs(pluginDb, { limit }) });
      return true;
    }

    // -----------------------------------------------------------------------
    // 6. Agent Proposals (Pending -> Approve / Reject)
    // -----------------------------------------------------------------------
    if (subPath === '/proposals') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const sp = url?.searchParams || new URLSearchParams();
      const status = sp.get('status') || 'pending';
      sendJson(res, 200, { ok: true, proposals: listProposals(pluginDb, { status }) });
      return true;
    }

    const propApproveMatch = subPath.match(/^\/proposals\/([^/]+)\/approve$/);
    if (propApproveMatch) {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const propId = safeDecodeURIComponent(propApproveMatch[1]).trim();
      const result = approveProposal(pluginDb, masterKey, propId, { actor });
      if (!result) {
        sendError(res, 404, '提案不存在');
        return true;
      }
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    const propRejectMatch = subPath.match(/^\/proposals\/([^/]+)\/reject$/);
    if (propRejectMatch) {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const propId = safeDecodeURIComponent(propRejectMatch[1]).trim();
      const proposal = rejectProposal(pluginDb, propId, { actor });
      if (!proposal) {
        sendError(res, 404, '提案不存在');
        return true;
      }
      sendJson(res, 200, { ok: true, proposal });
      return true;
    }

    // -----------------------------------------------------------------------
    // 7. Bulk Import (Staged Server-Side Memory, Zero-Plaintext Preview)
    // -----------------------------------------------------------------------
    if (subPath === '/import/parse') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req, MAX_IMPORT_BODY_BYTES);
      const existingRows = pluginDb
        .prepare('SELECT title, domain, username_preview FROM keychain_items')
        .all()
        .map((r) => ({
          title: r.title,
          domain: r.domain,
          usernamePreview: r.username_preview,
        }));
      const preview = parseAndStageImport({
        format: body.format || 'auto',
        content: body.content || '',
        sessionKey,
        existingItems: existingRows,
      });
      sendJson(res, 200, preview);
      return true;
    }

    if (subPath === '/import/commit') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const consumed = consumeStagedImportBatch(body.batchId, sessionKey, {
        selectedTempIds: Array.isArray(body.selectedTempIds) ? body.selectedTempIds : null,
        skipDuplicates: Boolean(body.skipDuplicates),
      });

      let importedCount = 0;
      let skippedCount = consumed.skippedCount;
      for (const entry of consumed.entries) {
        try {
          createItem(
            pluginDb,
            masterKey,
            {
              title: entry.title,
              category: entry.category,
              siteUrl: entry.siteUrl,
              username: entry.username,
              secret: entry.secret,
              secondarySecret: entry.secondarySecret,
              notes: entry.notes,
              customFields: entry.customFields,
              tags: entry.tags,
              pinned: false,
            },
            { actor, source: `import_${consumed.detectedFormat}` }
          );
          importedCount += 1;
        } catch {
          skippedCount += 1;
        }
      }

      writeAuditLog(pluginDb, {
        action: 'import',
        actor,
        detail: `批量导入（格式：${consumed.detectedFormat}，成功 ${importedCount} 条，跳过 ${skippedCount} 条）`,
      });

      sendJson(res, 200, { ok: true, importedCount, skippedCount });
      return true;
    }

    // -----------------------------------------------------------------------
    // 8. Selective Non-Destructive Migration (Personal Notes & Legacy Vault)
    // -----------------------------------------------------------------------
    if (subPath === '/migrate/sources') {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }

      const notes = [];
      const coreSqlite = ctx.db?.db;
      if (coreSqlite && typeof coreSqlite.prepare === 'function') {
        try {
          const rows = coreSqlite
            .prepare(
              `SELECT id, title, body, occurred_at, location, updated_at, created_at
               FROM personal_notes
               WHERE deleted_at = ''
               ORDER BY updated_at DESC
               LIMIT 200`
            )
            .all();
          for (const row of rows) {
            notes.push(inspectPersonalNoteForMigration(row));
          }
          notes.sort((a, b) => {
            if (a.looksLikeCredential !== b.looksLikeCredential) {
              return a.looksLikeCredential ? -1 : 1;
            }
            return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
          });
        } catch {
          // personal_notes table may be absent in minimal harnesses
        }
      }

      const vaultKeys = [];
      const vaultRef = ctx.vault || pluginCtx?.vault;
      if (vaultRef && typeof vaultRef.listSecrets === 'function') {
        try {
          const secrets = vaultRef.listSecrets() || [];
          for (const s of secrets) {
            const sysKey = isSystemVaultKey(s);
            vaultKeys.push({
              keyName: s.keyName,
              label: s.label || s.keyName,
              category: s.category || 'other',
              preview: s.maskedPreview || '••••••',
              targetHost: s.targetHost || '',
              updatedAt: s.updatedAt || '',
              isSystemKey: sysKey,
            });
          }
          vaultKeys.sort((a, b) => {
            if (a.isSystemKey !== b.isSystemKey) {
              return a.isSystemKey ? 1 : -1;
            }
            return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
          });
        } catch {
          // vault may be unavailable in isolated test
        }
      }

      sendJson(res, 200, { ok: true, notes, vaultKeys });
      return true;
    }

    if (subPath === '/migrate/commit') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const noteIds = Array.isArray(body.noteIds) ? [...new Set(body.noteIds.map((x) => String(x || '').trim()).filter(Boolean))] : [];
      const vaultKeyNames = Array.isArray(body.vaultKeyNames)
        ? [...new Set(body.vaultKeyNames.map((x) => String(x || '').trim()).filter(Boolean))]
        : [];

      let migratedCount = 0;
      let skippedCount = 0;

      // 1) Migrate selected Personal Notes (non-destructive)
      const coreSqlite = ctx.db?.db;
      if (noteIds.length > 0 && coreSqlite && typeof coreSqlite.prepare === 'function') {
        const stmt = coreSqlite.prepare(
          "SELECT id, title, body, occurred_at, location, updated_at, created_at FROM personal_notes WHERE id = ? AND deleted_at = '' LIMIT 1"
        );
        for (const noteId of noteIds) {
          const row = stmt.get(noteId);
          if (!row) {
            skippedCount += 1;
            continue;
          }
          const payload = extractCredentialPayloadFromNote(row);
          createItem(pluginDb, masterKey, payload, { actor, source: 'migrate_note' });
          migratedCount += 1;
        }
      } else {
        skippedCount += noteIds.length;
      }

      // 2) Migrate selected Legacy Agent Vault keys (non-destructive)
      const vaultRef = ctx.vault || pluginCtx?.vault;
      if (vaultKeyNames.length > 0 && vaultRef) {
        for (const keyName of vaultKeyNames) {
          let meta = null;
          let plaintext = '';
          try {
            if (typeof vaultRef.revealSecret === 'function') {
              const revealed = vaultRef.revealSecret(keyName, {
                actorRole: 'user',
                note: '用户确认迁移至个人钥匙串 Keychain',
              });
              meta = revealed;
              plaintext = String(revealed?.value ?? '');
            } else {
              meta = typeof vaultRef.getSecretMeta === 'function' ? vaultRef.getSecretMeta(keyName) : null;
              plaintext =
                typeof vaultRef.resolveSecretRef === 'function'
                  ? String(vaultRef.resolveSecretRef(`vault://${keyName}`) || '')
                  : '';
            }
          } catch {
            meta = null;
            plaintext = '';
          }

          if (!meta && !plaintext) {
            skippedCount += 1;
            continue;
          }

          const title = String(meta?.label || keyName).trim() || keyName;
          const siteUrl = String(meta?.targetHost || '').trim();
          const category = mapVaultCategoryToKeychain(meta?.category, keyName, title, siteUrl);
          const notesLines = [`迁移自旧版密钥库：vault://${meta?.keyName || keyName}`];
          if (meta?.description) notesLines.push(`说明：${meta.description}`);

          createItem(
            pluginDb,
            masterKey,
            {
              title,
              category,
              siteUrl,
              username: '',
              secret: plaintext,
              secondarySecret: '',
              notes: notesLines.join('\n'),
              customFields: [
                {
                  label: '原 Vault Key',
                  value: String(meta?.keyName || keyName),
                  sensitive: false,
                },
              ],
              tags: ['迁移-Vault'],
              pinned: false,
            },
            { actor, source: 'migrate_vault' }
          );
          migratedCount += 1;
        }
      } else {
        skippedCount += vaultKeyNames.length;
      }

      writeAuditLog(pluginDb, {
        action: 'migrate',
        actor,
        detail: `选择性迁移完成（笔记 ${noteIds.length} 选、Vault ${vaultKeyNames.length} 选；成功 ${migratedCount}，跳过 ${skippedCount}）`,
      });

      sendJson(res, 200, { ok: true, migratedCount, skippedCount });
      return true;
    }

    // -----------------------------------------------------------------------
    // 9. Native Self-Hosted Bitwarden / Vaultwarden Direct Sync (Read-Only Pull)
    // -----------------------------------------------------------------------
    if (subPath === '/bitwarden/config') {
      if (method === 'GET') {
        const config = getSyncSourceConfig(pluginDb, masterKey, 'bitwarden');
        sendJson(res, 200, { ok: true, config });
        return true;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const config = saveSyncSourceConfig(pluginDb, masterKey, body, { id: 'bitwarden', actor });
        sendJson(res, 200, { ok: true, config });
        return true;
      }
      if (method === 'DELETE') {
        const deleted = deleteSyncSourceConfig(pluginDb, { id: 'bitwarden', actor });
        const config = getSyncSourceConfig(pluginDb, masterKey, 'bitwarden');
        sendJson(res, 200, { ok: true, deleted, config });
        return true;
      }
      sendError(res, 405, 'Method not allowed');
      return true;
    }

    if (subPath === '/bitwarden/test') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const result = await executeBitwardenTest({ pluginDb, masterKey, overrides: body });
      sendJson(res, 200, result);
      return true;
    }

    if (subPath === '/bitwarden/sync') {
      if (method !== 'POST') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const body = await readJsonBody(req);
      const result = await executeBitwardenSync({ pluginDb, masterKey, actor, overrides: body });
      sendJson(res, 200, result);
      return true;
    }

    sendError(res, 404, `Keychain endpoint not found: ${method} ${pathname}`);
    return true;
  } catch (err) {
    const status = Number(err?.statusCode) || 500;
    const message = err?.message || '个人钥匙串处理请求失败';
    sendJson(res, status, {
      ok: false,
      error: message,
      ...(err?.extra && typeof err.extra === 'object' ? err.extra : {}),
    });
    return true;
  }
}
