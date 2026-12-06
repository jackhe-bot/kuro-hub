import fs from 'node:fs';
import {
  API_CSP,
  SECURITY_HEADERS,
  readJsonBody,
  safeDecodeURIComponent,
  sendError,
  sendJson,
} from '../http-utils.mjs';
import {
  MAX_BACKUP_UPLOAD_BYTES,
  createSnapshot,
  deleteSnapshot,
  getBackupSchedule,
  getDataFootprint,
  getSnapshotDir,
  getSnapshotFile,
  listSnapshots,
  previewBackupBuffer,
  previewSnapshotById,
  restoreFromBackup,
  saveBackupSchedule,
} from '../lib/backup-manager.mjs';

// 64MB binary expands to ~85.3MB in base64 + JSON wrapper overhead
const MAX_UPLOAD_JSON_BYTES = 90 * 1024 * 1024;

function sendRouteError(res, err) {
  const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
  const message = err?.message || '备份与恢复请求处理失败';
  const code = err?.code || err?.extra?.code || undefined;
  const extra = {
    ...(err?.extra && typeof err.extra === 'object' ? err.extra : {}),
    ...(code ? { code } : {}),
    message,
  };
  return sendError(res, status, message, extra);
}

function decodeBackupBase64(rawBase64) {
  if (typeof rawBase64 !== 'string' || !rawBase64.trim()) {
    const err = new Error('fileBase64 不能为空');
    err.statusCode = 400;
    err.code = 'INVALID_BASE64';
    throw err;
  }
  let cleaned = rawBase64.trim();
  const dataUrlIdx = cleaned.indexOf(';base64,');
  if (dataUrlIdx !== -1 && cleaned.startsWith('data:')) {
    cleaned = cleaned.slice(dataUrlIdx + ';base64,'.length);
  }
  cleaned = cleaned.replace(/\s+/g, '');
  if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    const err = new Error('fileBase64 编码格式无效');
    err.statusCode = 400;
    err.code = 'INVALID_BASE64';
    throw err;
  }
  const buf = Buffer.from(cleaned, 'base64');
  if (buf.length === 0) {
    const err = new Error('上传的备份文件内容为空');
    err.statusCode = 400;
    err.code = 'INVALID_BACKUP_ARCHIVE';
    throw err;
  }
  if (buf.length > MAX_BACKUP_UPLOAD_BYTES) {
    const err = new Error('备份文件超过 64MB 上传大小上限');
    err.statusCode = 413;
    err.code = 'BACKUP_TOO_LARGE';
    throw err;
  }
  return buf;
}

function sanitizeDownloadFilename(name) {
  const cleaned = String(name || 'kuro-hub-snapshot.tar.gz').replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned || 'kuro-hub-snapshot.tar.gz';
}

export async function handleBackupRoutes(ctx) {
  const { req, res, pathname, config, db, user } = ctx;
  const method = String(req.method || 'GET').toUpperCase();

  if (!pathname || (pathname !== '/api/backup' && !pathname.startsWith('/api/backup/'))) {
    return false;
  }

  if (!user) {
    sendError(res, 401, 'Authentication required');
    return true;
  }

  const actor = user.username || 'admin';

  try {
    // 1. GET /api/backup/status
    if (method === 'GET' && pathname === '/api/backup/status') {
      const footprint = getDataFootprint(db);
      const schedule = getBackupSchedule(db);
      const snapshots = listSnapshots(db);
      const snapshotDir = getSnapshotDir(db);
      sendJson(res, 200, {
        ok: true,
        footprint,
        schedule,
        snapshots,
        snapshotDir,
      });
      return true;
    }

    // 2. POST /api/backup/create
    if (method === 'POST' && pathname === '/api/backup/create') {
      const body = await readJsonBody(req);
      const rawKind = body.kind !== undefined ? String(body.kind).trim().toLowerCase() : 'manual';
      const kind = rawKind === 'auto' || rawKind === 'pre_restore' ? rawKind : 'manual';
      const snapshot = createSnapshot(db, {
        kind,
        label: body.label ?? '',
        passphrase: body.passphrase ?? '',
        actor,
        appVersion: config?.version || '1.0.0',
      });
      sendJson(res, 200, { ok: true, snapshot });
      return true;
    }

    // 3. PUT /api/backup/schedule
    if (method === 'PUT' && pathname === '/api/backup/schedule') {
      const body = await readJsonBody(req);
      const schedule = saveBackupSchedule(db, {
        enabled: body.enabled,
        frequency: body.frequency,
        hour: body.hour,
        retentionCount: body.retentionCount,
      });
      db.addAudit?.({
        actor,
        module: 'backup',
        action: 'update_schedule',
        target: 'hub_backup_schedule',
        detail: `enabled=${schedule.enabled}, frequency=${schedule.frequency}, hour=${schedule.hour}, retention=${schedule.retentionCount}`,
      });
      sendJson(res, 200, { ok: true, schedule });
      return true;
    }

    // 4. POST /api/backup/preview
    if (method === 'POST' && pathname === '/api/backup/preview') {
      const body = await readJsonBody(req, MAX_UPLOAD_JSON_BYTES);
      const passphrase = typeof body.passphrase === 'string' ? body.passphrase : '';

      let preview;
      if (body.fileBase64 !== undefined && body.fileBase64 !== null && String(body.fileBase64).trim() !== '') {
        const buffer = decodeBackupBase64(body.fileBase64);
        preview = previewBackupBuffer({
          buffer,
          filename: String(body.filename || 'upload.tar.gz'),
          passphrase,
        });
      } else if (body.snapshotId) {
        preview = previewSnapshotById({
          db,
          snapshotId: body.snapshotId,
          passphrase,
        });
      } else {
        sendError(res, 400, '请提供 snapshotId 或 fileBase64', { code: 'MISSING_BACKUP_SOURCE' });
        return true;
      }

      sendJson(res, 200, preview);
      return true;
    }

    // 5. POST /api/backup/restore
    if (method === 'POST' && pathname === '/api/backup/restore') {
      const body = await readJsonBody(req, MAX_UPLOAD_JSON_BYTES);
      if (body.confirmRestore !== true) {
        sendError(res, 400, '恢复操作必须显式确认（confirmRestore: true）', {
          code: 'CONFIRM_REQUIRED',
          message: '恢复操作必须显式确认（confirmRestore: true）',
        });
        return true;
      }

      const passphrase = typeof body.passphrase === 'string' ? body.passphrase : '';
      let buffer = null;
      let snapshotId = '';
      let filename = '';

      if (body.fileBase64 !== undefined && body.fileBase64 !== null && String(body.fileBase64).trim() !== '') {
        buffer = decodeBackupBase64(body.fileBase64);
        filename = String(body.filename || 'upload.tar.gz');
      } else if (body.snapshotId) {
        snapshotId = String(body.snapshotId);
      } else {
        sendError(res, 400, '请提供 snapshotId 或 fileBase64', { code: 'MISSING_BACKUP_SOURCE' });
        return true;
      }

      const result = restoreFromBackup({
        db,
        buffer,
        snapshotId,
        filename,
        passphrase,
        actor,
      });
      sendJson(res, 200, result);
      return true;
    }

    // 6. GET /api/backup/snapshots/:id/download
    const downloadMatch = pathname.match(/^\/api\/backup\/snapshots\/([^/]+)\/download$/);
    if (downloadMatch) {
      if (method !== 'GET') {
        sendError(res, 405, 'Method not allowed');
        return true;
      }
      const id = safeDecodeURIComponent(downloadMatch[1]);
      const { entry, filePath } = getSnapshotFile(db, id);
      const stat = fs.statSync(filePath);
      const safeName = sanitizeDownloadFilename(entry.filename);

      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Security-Policy': API_CSP,
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${safeName}"`,
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
      });

      await new Promise((resolve) => {
        const stream = fs.createReadStream(filePath);
        stream.on('error', () => {
          if (!res.writableEnded) res.end();
          resolve();
        });
        res.on('close', resolve);
        res.on('finish', resolve);
        stream.pipe(res);
      });
      return true;
    }

    // 7. DELETE /api/backup/snapshots/:id
    const itemMatch = pathname.match(/^\/api\/backup\/snapshots\/([^/]+)$/);
    if (itemMatch) {
      const id = safeDecodeURIComponent(itemMatch[1]);
      if (method === 'DELETE') {
        const result = deleteSnapshot(db, id, { actor });
        sendJson(res, 200, result);
        return true;
      }
      sendError(res, 405, 'Method not allowed');
      return true;
    }

    return false;
  } catch (err) {
    sendRouteError(res, err);
    return true;
  }
}
