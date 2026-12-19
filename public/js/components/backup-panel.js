/**
 * Kuro Hub — Snapshot Backup & Safe Restore Panel (Standalone SSOT Component)
 * Shared by both System Settings (`settings-tab`) and Plugin Center (`backup` customPanel).
 */

import { apiDelete, apiGet, apiPost, apiPut } from '../api.js';
import {
  badgeHtml,
  copyText,
  esc,
  fmtBytes,
  fmtDate,
  fmtRelative,
  toast,
} from '../components.js';

function snapshotKindMeta(kind) {
  const k = String(kind || '').trim().toLowerCase();
  if (k === 'manual') return { label: '手动', tone: 'accent' };
  if (k === 'auto') return { label: '定时', tone: 'teal' };
  if (k === 'pre_restore') return { label: '恢复前保护', tone: 'warn' };
  return { label: kind || '快照', tone: 'neutral' };
}

function formatHourLabel(hour) {
  const h = Math.min(23, Math.max(0, Math.floor(Number(hour) || 0)));
  return `${String(h).padStart(2, '0')}:00`;
}

function formatSnapshotCountsLine(counts) {
  if (!counts || typeof counts !== 'object') return '';
  const parts = [];
  if (counts.chatRooms !== undefined) parts.push(`会话 ${Number(counts.chatRooms) || 0}`);
  if (counts.chatMessages !== undefined) parts.push(`消息 ${Number(counts.chatMessages) || 0}`);
  if (counts.memories !== undefined) parts.push(`记忆 ${Number(counts.memories) || 0}`);
  const mediaTotal =
    (Number(counts.personalAttachments ?? counts.attachments) || 0) +
    (Number(counts.artifacts) || 0);
  if (
    counts.personalAttachments !== undefined ||
    counts.attachments !== undefined ||
    counts.artifacts !== undefined
  ) {
    parts.push(`附件/产物 ${mediaTotal}`);
  }
  return parts.join(' · ');
}

function triggerSnapshotDownload(snapshotId, filename = '') {
  if (!snapshotId) return;
  const a = document.createElement('a');
  a.href = `/api/backup/snapshots/${encodeURIComponent(snapshotId)}/download`;
  if (filename) a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取本地快照文件失败'));
    reader.onload = () => {
      const raw = String(reader.result || '');
      const commaIdx = raw.indexOf(',');
      const b64 = commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw;
      if (!b64) {
        reject(new Error('所选文件内容为空'));
        return;
      }
      resolve(b64);
    };
    reader.readAsDataURL(file);
  });
}

export function renderBackupPanel(hostEl, ctx = {}, { onCloseHost = null, pluginsList: initialPlugins = null } = {}) {
  if (!hostEl) return () => {};
  let destroyed = false;
  let pluginsList = Array.isArray(initialPlugins) ? initialPlugins : [];

  let backupLoaded = false;
  let backupLoading = false;
  let backupError = null;
  let backupData = null;

  let snapLabel = '';
  let snapEncrypt = false;
  let snapPassphrase = '';
  let snapPassVisible = false;
  let snapCreating = false;
  let snapCreatingAction = '';

  let scheduleDraft = {
    enabled: false,
    frequency: 'daily',
    hour: 4,
    retentionCount: 7,
  };
  let scheduleSaving = false;

  let pendingDeleteId = null;
  let deletingId = null;
  let restoreState = null;

  function navigateTo(view, params = null) {
    if (typeof onCloseHost === 'function') onCloseHost();
    if (typeof ctx?.navigate === 'function') {
      ctx.navigate(view, params);
    } else if (typeof ctx?.store?.navigate === 'function') {
      ctx.store.navigate(view, params);
    } else {
      window.location.hash = view === 'plugins' && params?.pluginId
        ? `#/plugins?plugin=${encodeURIComponent(params.pluginId)}`
        : `#/${view}`;
    }
  }

  function syncScheduleDraft(sched = {}) {
    const rawFreq = String(sched?.frequency || 'daily').trim();
    const validFreq = ['daily', 'every3days', 'weekly'].includes(rawFreq) ? rawFreq : 'daily';
    const parsedHour = Number(sched?.hour);
    const parsedRetention = Number(sched?.retentionCount);
    scheduleDraft = {
      enabled: Boolean(sched?.enabled),
      frequency: validFreq,
      hour: Number.isFinite(parsedHour) ? Math.min(23, Math.max(0, Math.floor(parsedHour))) : 4,
      retentionCount: Number.isFinite(parsedRetention)
        ? Math.min(30, Math.max(1, Math.round(parsedRetention)))
        : 7,
    };
  }

  async function fetchBackupStatus({ silent = false } = {}) {
    if (backupLoading) return;
    backupLoading = true;
    if (!silent) {
      backupError = null;
      render({ preserveScroll: true });
    }
    try {
      const [statusRes, pluginsRes] = await Promise.allSettled([
        apiGet('/api/backup/status'),
        pluginsList.length ? Promise.resolve({ plugins: pluginsList }) : apiGet('/api/plugins'),
      ]);
      if (destroyed) return;
      if (statusRes.status !== 'fulfilled') {
        throw statusRes.reason;
      }
      backupData = statusRes.value || {};
      syncScheduleDraft(backupData.schedule || {});
      if (pluginsRes.status === 'fulfilled' && Array.isArray(pluginsRes.value?.plugins)) {
        pluginsList = pluginsRes.value.plugins;
      }
      backupLoaded = true;
      backupError = null;
    } catch (err) {
      if (destroyed) return;
      backupError = err?.message || '无法加载备份中心状态';
      if (silent) toast(backupError, 'danger');
    } finally {
      backupLoading = false;
      if (!destroyed) render({ preserveScroll: true });
    }
  }

  function renderRestorePanel() {
    if (!restoreState) return '';

    const currentCounts = backupData?.footprint?.counts || {};
    const preview = restoreState.preview;
    const manifest = preview?.manifest || {};
    const meta = preview?.meta || {};
    const snapMeta = restoreState.snapshotMeta || {};
    const targetCounts = manifest.counts || meta.counts || snapMeta.counts || null;
    const sourceLabel = restoreState.source === 'upload' ? '上传文件' : '本地快照';
    const createdAt = manifest.createdAt || meta.createdAt || snapMeta.createdAt || '';
    const shaFull = String(preview?.sha256 || snapMeta.sha256 || '');
    const sizeBytes = preview?.sizeBytes ?? snapMeta.sizeBytes ?? 0;
    const fileCount = preview?.fileCount ?? manifest.fileCount ?? null;
    const isEncrypted = Boolean(preview?.encrypted ?? snapMeta.encrypted);

    const hasAttachCount =
      targetCounts &&
      (targetCounts.personalAttachments !== undefined ||
        targetCounts.attachments !== undefined ||
        targetCounts.artifacts !== undefined);
    const compareItems = targetCounts
      ? [
          {
            label: 'AI 会话',
            cur: `${Number(currentCounts.chatRooms) || 0} 房 / ${Number(currentCounts.chatMessages) || 0} 条`,
            next:
              targetCounts.chatRooms !== undefined
                ? `${Number(targetCounts.chatRooms) || 0} 房 / ${Number(targetCounts.chatMessages) || 0} 条`
                : `${Number(targetCounts.chatMessages) || 0} 条消息`,
          },
          {
            label: '长期记忆',
            cur: `${Number(currentCounts.memories) || 0} 条`,
            next: `${Number(targetCounts.memories) || 0} 条`,
          },
          ...(hasAttachCount
            ? [
                {
                  label: '附件与产物',
                  cur: `${(Number(currentCounts.personalAttachments) || 0) + (Number(currentCounts.artifacts) || 0)} 个`,
                  next: `${(Number(targetCounts.personalAttachments ?? targetCounts.attachments) || 0) + (Number(targetCounts.artifacts) || 0)} 个`,
                },
              ]
            : []),
        ]
      : [];

    let bodyHtml = '';
    if (restoreState.loading) {
      bodyHtml = `
        <div class="bk-restore-loading">
          <span class="bk-spinner" aria-hidden="true"></span>
          <span>正在校验快照完整性并读取清单…</span>
        </div>
      `;
    } else if (restoreState.needsPassphrase) {
      bodyHtml = `
        <div class="bk-restore-pass-box">
          <div class="bk-restore-hint">该快照已使用口令加密 (<code class="mono">.kurobak</code>)，请输入创建快照时设置的口令以解密并校验清单。</div>
          ${restoreState.error ? `<div class="bk-restore-err">${esc(restoreState.error)}</div>` : ''}
          <form id="bkRestorePassForm" class="bk-restore-pass-form">
            <div class="bk-pass-input-wrap">
              <input
                class="codex-input bk-pass-input"
                id="bkRestorePassInput"
                type="${restoreState.passVisible ? 'text' : 'password'}"
                autocomplete="off"
                placeholder="输入快照解密口令"
                value="${esc(restoreState.passphrase)}"
              />
              <button type="button" class="bk-pass-eye" id="btnToggleRestorePassVis" aria-label="${restoreState.passVisible ? '隐藏口令' : '显示口令'}">
                ${restoreState.passVisible ? '隐藏' : '显示'}
              </button>
            </div>
            <div class="bk-restore-actions">
              <button type="button" class="btn btn-ghost btn-sm" id="btnCancelRestore">取消</button>
              <button type="submit" class="btn btn-primary btn-sm" id="btnVerifyRestorePass">解密并校验</button>
            </div>
          </form>
        </div>
      `;
    } else if (restoreState.error && !preview) {
      bodyHtml = `
        <div class="bk-restore-err">${esc(restoreState.error)}</div>
        <div class="bk-restore-actions" style="margin-top:10px;">
          <button type="button" class="btn btn-ghost btn-sm" id="btnCancelRestore">关闭</button>
        </div>
      `;
    } else if (preview) {
      bodyHtml = `
        <div class="bk-restore-meta-grid">
          <div class="bk-restore-meta-item">
            <span class="bk-meta-k">快照文件</span>
            <span class="bk-meta-v mono truncate" title="${esc(preview.filename || meta.filename || restoreState.filename)}">${esc(preview.filename || meta.filename || restoreState.filename)}</span>
          </div>
          <div class="bk-restore-meta-item">
            <span class="bk-meta-k">拍摄时间</span>
            <span class="bk-meta-v mono">${esc(createdAt ? fmtDate(createdAt) : '—')}</span>
          </div>
          <div class="bk-restore-meta-item">
            <span class="bk-meta-k">SHA-256 校验</span>
            <span class="bk-meta-v mono">
              ${
                shaFull
                  ? `<button type="button" class="bk-hash-copy" id="btnCopyRestoreHash" title="点击复制完整 SHA-256">${esc(shaFull.slice(0, 14))}…</button>`
                  : '—'
              }
            </span>
          </div>
          <div class="bk-restore-meta-item">
            <span class="bk-meta-k">归档规模</span>
            <span class="bk-meta-v mono">${esc(fmtBytes(sizeBytes))}${fileCount !== null ? ` · ${Number(fileCount)} 个文件` : ''}</span>
          </div>
        </div>

        ${
          compareItems.length
            ? `
          <div class="bk-compare-block">
            <div class="bk-compare-head">数据规模对比（当前全站 → 快照内容）</div>
            <div class="bk-compare-grid">
              ${compareItems
                .map(
                  (it) => `
                <div class="bk-compare-chip">
                  <span class="bk-compare-label">${esc(it.label)}</span>
                  <span class="bk-compare-vals mono">
                    <span class="bk-val-cur">${esc(it.cur)}</span>
                    <span class="bk-val-arrow" aria-hidden="true">→</span>
                    <span class="bk-val-next">${esc(it.next)}</span>
                  </span>
                </div>
              `
                )
                .join('')}
            </div>
          </div>
        `
            : ''
        }

        <div class="bk-safety-banner">
          <span class="bk-safety-text">恢复前系统将自动为当前全站数据拍摄一份「恢复前保护快照」，随时可回滚</span>
        </div>

        ${restoreState.error ? `<div class="bk-restore-err">${esc(restoreState.error)}</div>` : ''}

        <label class="bk-confirm-check" for="bkRestoreConfirmCheck">
          <input type="checkbox" id="bkRestoreConfirmCheck" ${restoreState.confirmed ? 'checked' : ''} ${restoreState.restoring ? 'disabled' : ''} />
          <span>我已核对快照内容，确认覆盖当前全站数据</span>
        </label>

        <div class="bk-restore-actions">
          <button type="button" class="btn btn-ghost btn-sm" id="btnCancelRestore" ${restoreState.restoring ? 'disabled' : ''}>取消</button>
          <button
            type="button"
            class="btn btn-danger btn-sm bk-btn-restore-exec"
            id="btnExecRestore"
            ${!restoreState.confirmed || restoreState.restoring ? 'disabled' : ''}
          >
            ${restoreState.restoring ? '正在安全恢复…' : '确认安全恢复'}
          </button>
        </div>
      `;
    }

    return `
      <div class="bk-restore-panel" id="bkRestorePanel">
        <div class="bk-restore-head">
          <div class="bk-restore-title-row">
            <span class="bk-restore-title">安全恢复校验</span>
            ${badgeHtml(sourceLabel, restoreState.source === 'upload' ? 'indigo' : 'accent')}
            ${isEncrypted ? `<span class="badge badge-indigo">加密</span>` : ''}
            ${preview ? badgeHtml('校验通过', 'ok') : ''}
          </div>
          <button type="button" class="bk-restore-close" id="btnCloseRestorePanel" aria-label="关闭恢复预览" ${restoreState.restoring ? 'disabled' : ''}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <div class="bk-restore-body">${bodyHtml}</div>
      </div>
    `;
  }

  async function handleCreateSnapshot(downloadAfter = false) {
    if (snapCreating) return;
    const cleanLabel = String(snapLabel || '').trim();
    const cleanPass = String(snapPassphrase || '');
    if (snapEncrypt && cleanPass.length < 4) {
      toast('加密口令至少需要 4 位字符', 'warn');
      hostEl.querySelector('#bkSnapPassphrase')?.focus();
      return;
    }

    snapCreating = true;
    snapCreatingAction = downloadAfter ? 'create_download' : 'create';
    render({ preserveScroll: true });
    try {
      const payload = {};
      if (cleanLabel) payload.label = cleanLabel;
      if (snapEncrypt) payload.passphrase = cleanPass;
      const res = await apiPost('/api/backup/create', payload);
      if (destroyed) return;
      const created = res?.snapshot;
      snapLabel = '';
      snapPassphrase = '';
      snapEncrypt = false;
      snapPassVisible = false;
      if (downloadAfter && created?.id) {
        triggerSnapshotDownload(created.id, created.filename || '');
        toast('全站快照已创建，正在下载归档文件', 'ok');
      } else {
        toast('全站快照已成功创建', 'ok');
      }
      await fetchBackupStatus({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '创建快照失败', 'danger');
    } finally {
      snapCreating = false;
      snapCreatingAction = '';
      if (!destroyed) render({ preserveScroll: true });
    }
  }

  async function handleSaveSchedule() {
    if (scheduleSaving) return;
    const parsedHour = Number(scheduleDraft.hour);
    const parsedRetention = Number(scheduleDraft.retentionCount);
    const hour = Number.isFinite(parsedHour) ? Math.min(23, Math.max(0, Math.floor(parsedHour))) : 4;
    const retentionCount = Number.isFinite(parsedRetention)
      ? Math.min(30, Math.max(1, Math.round(parsedRetention)))
      : 7;

    scheduleSaving = true;
    render({ preserveScroll: true });
    try {
      const res = await apiPut('/api/backup/schedule', {
        enabled: Boolean(scheduleDraft.enabled),
        frequency: scheduleDraft.frequency || 'daily',
        hour,
        retentionCount,
      });
      if (destroyed) return;
      if (res?.schedule) {
        if (!backupData) backupData = {};
        backupData.schedule = res.schedule;
        syncScheduleDraft(res.schedule);
      }
      toast(scheduleDraft.enabled ? '定时自动快照策略已保存并启用' : '定时自动快照已暂停并保存', 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '保存自动快照策略失败', 'danger');
    } finally {
      scheduleSaving = false;
      if (!destroyed) render({ preserveScroll: true });
    }
  }

  async function handleDeleteSnapshot(snapshotId) {
    if (!snapshotId || deletingId) return;
    deletingId = snapshotId;
    render({ preserveScroll: true });
    try {
      await apiDelete(`/api/backup/snapshots/${encodeURIComponent(snapshotId)}`);
      if (destroyed) return;
      if (pendingDeleteId === snapshotId) pendingDeleteId = null;
      if (restoreState?.source === 'snapshot' && restoreState?.snapshotId === snapshotId) {
        restoreState = null;
      }
      toast('已删除该本地快照', 'ok');
      await fetchBackupStatus({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '删除快照失败', 'danger');
    } finally {
      deletingId = null;
      if (!destroyed) render({ preserveScroll: true });
    }
  }

  async function runRestorePreview({ passphrase } = {}) {
    if (!restoreState) return;
    const wasPromptingPass = Boolean(restoreState.needsPassphrase);
    const activePass = passphrase !== undefined ? passphrase : restoreState.passphrase;
    restoreState = {
      ...restoreState,
      passphrase: activePass || '',
      loading: true,
      error: '',
      preview: null,
      confirmed: false,
    };
    render({ preserveScroll: true });

    try {
      const payload =
        restoreState.source === 'snapshot'
          ? { snapshotId: restoreState.snapshotId }
          : { fileBase64: restoreState.fileBase64, filename: restoreState.filename };
      if (activePass) payload.passphrase = activePass;

      const res = await apiPost('/api/backup/preview', payload);
      if (destroyed || !restoreState) return;

      if (res?.needsPassphrase) {
        restoreState = {
          ...restoreState,
          loading: false,
          needsPassphrase: true,
          preview: null,
          error: wasPromptingPass && activePass ? '口令校验未通过，请重新输入' : '',
        };
      } else {
        restoreState = {
          ...restoreState,
          loading: false,
          needsPassphrase: false,
          preview: res,
          error: '',
        };
      }
    } catch (err) {
      if (destroyed || !restoreState) return;
      const errNeedsPass = Boolean(err?.data?.needsPassphrase || wasPromptingPass);
      restoreState = {
        ...restoreState,
        loading: false,
        needsPassphrase: errNeedsPass,
        preview: null,
        error: err?.message || (errNeedsPass ? '解密失败，请核对快照口令' : '无法校验或解析该快照'),
      };
    }

    if (!destroyed) {
      render({ preserveScroll: true });
      if (restoreState?.needsPassphrase) {
        hostEl.querySelector('#bkRestorePassInput')?.focus();
      }
    }
  }

  function openSnapshotRestorePreview(snapshotId) {
    const snapshots = Array.isArray(backupData?.snapshots) ? backupData.snapshots : [];
    const snap = snapshots.find((s) => s.id === snapshotId);
    if (!snap) return;
    pendingDeleteId = null;
    restoreState = {
      source: 'snapshot',
      snapshotId: snap.id,
      filename: snap.filename || snap.label || snap.id,
      snapshotMeta: snap,
      loading: true,
      error: '',
      needsPassphrase: false,
      passphrase: '',
      passVisible: false,
      preview: null,
      confirmed: false,
      restoring: false,
    };
    runRestorePreview();
    requestAnimationFrame(() => {
      hostEl.querySelector('#bkRestorePanel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }

  async function handleUploadRestoreFile(file) {
    if (!file) return;
    if (file.size > 64 * 1024 * 1024) {
      toast('备份文件超过 64 MB 上传大小上限', 'warn');
      return;
    }
    pendingDeleteId = null;
    restoreState = {
      source: 'upload',
      fileBase64: '',
      filename: file.name,
      snapshotMeta: null,
      loading: true,
      error: '',
      needsPassphrase: false,
      passphrase: '',
      passVisible: false,
      preview: null,
      confirmed: false,
      restoring: false,
    };
    render({ preserveScroll: true });
    requestAnimationFrame(() => {
      hostEl.querySelector('#bkRestorePanel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    try {
      const b64 = await readFileAsBase64(file);
      if (destroyed || !restoreState) return;
      restoreState.fileBase64 = b64;
      await runRestorePreview();
    } catch (err) {
      if (destroyed || !restoreState) return;
      restoreState = {
        ...restoreState,
        loading: false,
        error: err?.message || '读取上传的快照文件失败',
      };
      render({ preserveScroll: true });
    }
  }

  async function handleExecuteRestore() {
    if (!restoreState || !restoreState.preview || !restoreState.confirmed || restoreState.restoring) return;
    restoreState = { ...restoreState, restoring: true, error: '' };
    render({ preserveScroll: true });

    try {
      const payload =
        restoreState.source === 'snapshot'
          ? { snapshotId: restoreState.snapshotId, confirmRestore: true }
          : { fileBase64: restoreState.fileBase64, filename: restoreState.filename, confirmRestore: true };
      if (restoreState.passphrase) payload.passphrase = restoreState.passphrase;

      const res = await apiPost('/api/backup/restore', payload);
      if (destroyed) return;
      const preName = res?.preRestoreSnapshot?.filename;
      toast(
        preName
          ? '安全恢复完成（已自动保存恢复前保护快照），即将刷新页面…'
          : '全站数据已安全恢复，即将刷新页面…',
        'ok',
        4000
      );
      setTimeout(() => {
        window.location.reload();
      }, 1200);
    } catch (err) {
      if (destroyed || !restoreState) return;
      restoreState = {
        ...restoreState,
        restoring: false,
        error: err?.message || '执行快照恢复失败，当前数据未被破坏',
      };
      toast(restoreState.error, 'danger');
      render({ preserveScroll: true });
    }
  }

  function render({ preserveScroll = false } = {}) {
    if (destroyed) return;
    const scrollParent = hostEl.closest('.codex-settings-content') || hostEl;
    const prevScroll = preserveScroll ? scrollParent.scrollTop : 0;

    const fp = backupData?.footprint || {};
    const counts = fp.counts || {};
    const sched = backupData?.schedule || {};
    const snapshots = Array.isArray(backupData?.snapshots) ? backupData.snapshots : [];

    const mediaBytes = (Number(fp.attachmentsBytes) || 0) + (Number(fp.artifactsBytes) || 0);
    const enabledPlugins = pluginsList.filter((p) => p && p.enabled);
    const pluginStorageBytes = enabledPlugins.reduce(
      (sum, p) => sum + (p.storage?.exists ? Number(p.storage.sizeBytes || 0) : 0),
      0
    );
    const initializedPluginDbCount = enabledPlugins.filter((p) => p.storage?.exists).length;
    const freqOptions = [
      { value: 'daily', label: '每天' },
      { value: 'every3days', label: '每 3 天' },
      { value: 'weekly', label: '每周' },
    ];
    const hourOptions = Array.from({ length: 24 }, (_, h) => ({
      value: h,
      label: formatHourLabel(h),
    }));

    const lastStatus = String(sched.lastAutoBackupStatus || '').trim().toLowerCase();
    const lastStatusBadge = sched.lastAutoBackupAt
      ? lastStatus === 'ok' || lastStatus === 'success'
        ? badgeHtml('正常', 'ok')
        : lastStatus === 'error' || lastStatus === 'failed'
          ? `<span class="badge badge-danger" title="${esc(sched.lastAutoBackupError || '上次自动备份失败')}">异常</span>`
          : ''
      : '';

    const backupCoreHtml =
      backupLoading && !backupLoaded
        ? `
        <section class="codex-settings-section">
          <h3 class="codex-settings-section-title">全站数据概览 &amp; 立即快照</h3>
          <div class="codex-settings-loading">
            <div class="bk-footprint-grid">
              <div class="skeleton-row" style="height:66px;border-radius:14px;"></div>
              <div class="skeleton-row" style="height:66px;border-radius:14px;"></div>
              <div class="skeleton-row" style="height:66px;border-radius:14px;"></div>
              <div class="skeleton-row" style="height:66px;border-radius:14px;"></div>
            </div>
            <div class="skeleton-row" style="width:100%;height:96px;margin-top:12px;border-radius:16px;"></div>
          </div>
        </section>
      `
        : backupError && !backupLoaded
          ? `
        <section class="codex-settings-section">
          <h3 class="codex-settings-section-title">全站快照备份中心</h3>
          <div class="codex-settings-list">
            <div class="bk-error-card">
              <div class="bk-error-text">
                <div class="codex-settings-row-title">无法获取快照备份状态</div>
                <div class="codex-settings-row-desc">${esc(backupError)}</div>
              </div>
              <button type="button" class="btn btn-primary btn-sm" id="btnRetryBackupStatus">重试加载</button>
            </div>
          </div>
        </section>
      `
          : `
        <section class="codex-settings-section">
          <div class="codex-settings-section-head">
            <h3 class="codex-settings-section-title">全站数据概览 &amp; 立即快照</h3>
            <button type="button" class="btn btn-ghost btn-sm bk-refresh-btn" id="btnRefreshBackup" ${backupLoading ? 'disabled' : ''}>
              ${backupLoading ? '刷新中…' : '刷新状态'}
            </button>
          </div>

          <div class="bk-footprint-grid">
            <div class="bk-metric-card">
              <div class="bk-metric-label">总数据体积</div>
              <div class="bk-metric-value mono">${esc(fmtBytes(fp.totalBytes))}</div>
              <div class="bk-metric-sub mono">SQLite 主库 ${esc(fmtBytes(fp.dbBytes))}</div>
            </div>
            <div class="bk-metric-card">
              <div class="bk-metric-label">已启用插件隔离库</div>
              <div class="bk-metric-value mono">${enabledPlugins.length} 个插件 · ${esc(fmtBytes(pluginStorageBytes))}</div>
              <div class="bk-metric-sub">已初始化独立库 ${initializedPluginDbCount} 个</div>
            </div>
            <div class="bk-metric-card">
              <div class="bk-metric-label">AI 会话 &amp; 长期记忆</div>
              <div class="bk-metric-value mono">${Number(counts.chatRooms) || 0} 房间 / ${Number(counts.chatMessages) || 0} 消息</div>
              <div class="bk-metric-sub">长期记忆 ${Number(counts.memories) || 0} 条</div>
            </div>
            <div class="bk-metric-card">
              <div class="bk-metric-label">图片附件 &amp; AI 产物</div>
              <div class="bk-metric-value mono">${esc(fmtBytes(mediaBytes))}</div>
              <div class="bk-metric-sub">附件 ${Number(counts.personalAttachments) || 0} · 产物 ${Number(counts.artifacts) || 0}</div>
            </div>
          </div>

          <div class="codex-settings-list bk-create-card">
            <form id="bkCreateSnapForm" class="bk-create-form">
              <div class="bk-create-main-row">
                <input
                  class="codex-input bk-label-input"
                  id="bkSnapLabel"
                  type="text"
                  maxlength="80"
                  placeholder="备注（可选，例如：升级前备份）"
                  value="${esc(snapLabel)}"
                  ${snapCreating ? 'disabled' : ''}
                />
                <div class="bk-create-btns">
                  <button type="submit" class="btn btn-primary btn-sm" id="btnCreateSnap" ${snapCreating ? 'disabled' : ''}>
                    ${snapCreating && snapCreatingAction === 'create' ? '创建中…' : '立即创建快照'}
                  </button>
                  <button type="button" class="btn btn-tonal btn-sm" id="btnCreateDownloadSnap" ${snapCreating ? 'disabled' : ''}>
                    ${snapCreating && snapCreatingAction === 'create_download' ? '打包中…' : '创建并下载'}
                  </button>
                </div>
              </div>

              <div class="bk-encrypt-row">
                <label class="bk-check-label" for="bkEncryptToggle">
                  <input type="checkbox" id="bkEncryptToggle" ${snapEncrypt ? 'checked' : ''} ${snapCreating ? 'disabled' : ''} />
                  <span>口令加密 <code class="mono">.kurobak</code></span>
                </label>
                ${
                  snapEncrypt
                    ? `
                  <div class="bk-pass-input-wrap bk-create-pass-wrap">
                    <input
                      class="codex-input bk-pass-input"
                      id="bkSnapPassphrase"
                      type="${snapPassVisible ? 'text' : 'password'}"
                      minlength="4"
                      autocomplete="new-password"
                      placeholder="设置加密口令（至少 4 位，恢复时必填）"
                      value="${esc(snapPassphrase)}"
                      ${snapCreating ? 'disabled' : ''}
                    />
                    <button type="button" class="bk-pass-eye" id="btnToggleSnapPassVis" aria-label="${snapPassVisible ? '隐藏口令' : '显示口令'}">
                      ${snapPassVisible ? '隐藏' : '显示'}
                    </button>
                  </div>
                `
                    : `<span class="bk-encrypt-hint">开启后将使用口令加密归档，离线保管更安全</span>`
                }
              </div>
            </form>
          </div>
        </section>

        <section class="codex-settings-section">
          <h3 class="codex-settings-section-title">定时自动快照策略</h3>
          <form id="bkScheduleForm" class="codex-settings-list">
            <div class="codex-settings-row">
              <div class="codex-settings-row-info">
                <label class="codex-settings-row-title" for="bkScheduleEnabled">启用定时自动快照</label>
                <div class="codex-settings-row-desc">按计划在后台静默拍摄全站快照并自动轮换清理过期自动备份（停用「快照与备份」插件时将同步暂停）</div>
              </div>
              <div class="codex-settings-row-ctrl">
                <label class="bk-switch">
                  <input type="checkbox" role="switch" id="bkScheduleEnabled" ${scheduleDraft.enabled ? 'checked' : ''} />
                  <span class="bk-switch-track" aria-hidden="true"><span class="bk-switch-thumb"></span></span>
                </label>
              </div>
            </div>

            <div class="bk-schedule-fields ${scheduleDraft.enabled ? '' : 'is-dimmed'}" id="bkScheduleFields">
              <div class="bk-schedule-controls">
                <div class="bk-field-col">
                  <label class="bk-field-label" for="bkScheduleFreq">备份频率</label>
                  <select class="codex-select bk-select-compact" id="bkScheduleFreq">
                    ${freqOptions
                      .map(
                        (opt) =>
                          `<option value="${esc(opt.value)}" ${scheduleDraft.frequency === opt.value ? 'selected' : ''}>${esc(opt.label)}</option>`
                      )
                      .join('')}
                  </select>
                </div>

                <div class="bk-field-col">
                  <label class="bk-field-label" for="bkScheduleHour">执行时间</label>
                  <select class="codex-select bk-select-compact mono" id="bkScheduleHour">
                    ${hourOptions
                      .map(
                        (opt) =>
                          `<option value="${opt.value}" ${Number(scheduleDraft.hour) === opt.value ? 'selected' : ''}>${esc(opt.label)}</option>`
                      )
                      .join('')}
                  </select>
                </div>

                <div class="bk-field-col">
                  <label class="bk-field-label" for="bkScheduleRetention">自动保留份数</label>
                  <div class="codex-num-group">
                    <input
                      class="codex-input codex-input-num"
                      id="bkScheduleRetention"
                      type="number"
                      min="1"
                      max="30"
                      step="1"
                      value="${esc(scheduleDraft.retentionCount)}"
                    />
                    <span class="codex-unit">份</span>
                  </div>
                </div>
              </div>
              <div class="bk-schedule-note">保留最近 1~30 份自动快照，手动快照不受影响</div>
            </div>

            <div class="bk-schedule-footer">
              <div class="bk-schedule-status">
                <span>上次自动备份：</span>
                <span class="mono">${esc(sched.lastAutoBackupAt ? fmtDate(sched.lastAutoBackupAt) : '尚未执行')}</span>
                ${lastStatusBadge}
                <span class="bk-sep" aria-hidden="true">·</span>
                <span>下次预计：</span>
                <span class="mono">${
                  sched.enabled && sched.nextRunAt
                    ? `${esc(fmtDate(sched.nextRunAt))} (${esc(fmtRelative(sched.nextRunAt))})`
                    : '未启用'
                }</span>
              </div>
              <button type="submit" class="btn btn-primary btn-sm" id="btnSaveSchedule" ${scheduleSaving ? 'disabled' : ''}>
                ${scheduleSaving ? '保存中…' : '保存策略'}
              </button>
            </div>
          </form>
        </section>

        <section class="codex-settings-section">
          <div class="codex-settings-section-head">
            <h3 class="codex-settings-section-title">
              <span>本地快照历史 &amp; 安全恢复</span>
              <span class="bk-count-pill mono">${snapshots.length} 份</span>
            </h3>
            <div class="bk-history-head-actions">
              <input type="file" id="bkUploadFileInput" accept=".tar.gz,.tgz,.kurobak,.gz" hidden />
              <button type="button" class="btn btn-tonal btn-sm" id="btnUploadRestore">上传快照恢复…</button>
            </div>
          </div>

          ${renderRestorePanel()}

          <div class="codex-settings-list bk-snap-list">
            ${
              snapshots.length === 0
                ? `
              <div class="bk-empty-snaps">
                <div class="bk-empty-title">暂无本地快照</div>
                <div class="bk-empty-desc">点击上方「立即创建快照」生成全站快照，或点击右上角「上传快照恢复…」导入外部备份包。</div>
              </div>
            `
                : snapshots
                    .map((snap) => {
                      const km = snapshotKindMeta(snap.kind);
                      const isPendingDel = pendingDeleteId === snap.id;
                      const isDeleting = deletingId === snap.id;
                      const isRestoringThis = restoreState?.source === 'snapshot' && restoreState?.snapshotId === snap.id;
                      const titleText = snap.label ? snap.label : snap.filename || snap.id;
                      const countsLine = formatSnapshotCountsLine(snap.counts);
                      const shortSha = snap.sha256 ? String(snap.sha256).slice(0, 10) : '';
                      return `
                        <div class="codex-settings-row bk-snap-row ${isRestoringThis ? 'is-selected' : ''}">
                          <div class="codex-settings-row-info bk-snap-info">
                            <div class="codex-settings-row-title bk-snap-title-line">
                              ${badgeHtml(km.label, km.tone)}
                              ${snap.encrypted ? `<span class="badge badge-indigo bk-lock-pill">加密</span>` : ''}
                              <span class="bk-snap-name truncate" title="${esc(snap.filename || titleText)}">${esc(titleText)}</span>
                            </div>
                            <div class="bk-snap-meta mono">
                              <span>${esc(fmtDate(snap.createdAt))}</span>
                              <span class="bk-sep">·</span>
                              <span>${esc(fmtBytes(snap.sizeBytes))}</span>
                              ${shortSha ? `<span class="bk-sep">·</span><span title="SHA-256: ${esc(snap.sha256)}">SHA ${esc(shortSha)}</span>` : ''}
                              ${snap.label && snap.filename ? `<span class="bk-sep">·</span><span class="bk-snap-fname truncate" title="${esc(snap.filename)}">${esc(snap.filename)}</span>` : ''}
                            </div>
                            ${countsLine ? `<div class="bk-snap-counts">${esc(countsLine)}</div>` : ''}
                          </div>
                          <div class="codex-settings-row-ctrl bk-snap-actions">
                            ${
                              isPendingDel
                                ? `
                              <span class="bk-del-confirm-text">确认删除？</span>
                              <button type="button" class="btn btn-danger btn-sm" data-bk-del-confirm="${esc(snap.id)}" ${isDeleting ? 'disabled' : ''}>
                                ${isDeleting ? '删除中…' : '确认'}
                              </button>
                              <button type="button" class="btn btn-ghost btn-sm" data-bk-del-cancel ${isDeleting ? 'disabled' : ''}>取消</button>
                            `
                                : `
                              <button type="button" class="btn btn-ghost btn-sm" data-bk-download="${esc(snap.id)}" data-bk-filename="${esc(snap.filename || '')}">下载</button>
                              <button type="button" class="btn btn-tonal btn-sm" data-bk-restore="${esc(snap.id)}">恢复</button>
                              <button type="button" class="btn btn-ghost btn-sm bk-btn-del" data-bk-del="${esc(snap.id)}">删除</button>
                            `
                            }
                          </div>
                        </div>
                      `;
                    })
                    .join('')
            }
          </div>
        </section>
      `;

    hostEl.innerHTML = `
      <div class="bk-standalone-wrap">
        ${backupCoreHtml}

        <section class="codex-settings-section">
          <div class="codex-settings-section-head">
            <h3 class="codex-settings-section-title">已启用插件隔离存储 (SQLite · ${enabledPlugins.length})</h3>
            <button type="button" class="btn btn-ghost btn-sm" id="btnBackupGoPluginCenter">前往插件中心 ↗</button>
          </div>
          <div class="codex-settings-list">
            ${
              enabledPlugins.length === 0
                ? `<div class="codex-settings-row"><div class="codex-settings-row-info"><div class="codex-settings-row-desc">当前未启用插件，暂无独立插件数据库</div></div></div>`
                : enabledPlugins
                    .map((p) => {
                      const displayName = p.uiOverride?.customName || p.name || p.id;
                      const st = p.storage || {};
                      const dbPath = st.dbPath || `<DATA_DIR>/plugins/${p.id}/${p.id}.sqlite`;
                      const sizeText = st.exists ? fmtBytes(st.sizeBytes || 0) : '未初始化 (0 B)';
                      return `
                        <div class="codex-settings-row">
                          <div class="codex-settings-row-info">
                            <div class="codex-settings-row-title">
                              <span>${esc(displayName)}</span>
                              <span class="badge badge-neutral mono">${esc(st.storageMode || 'data-root')}</span>
                            </div>
                            <div class="codex-settings-row-desc mono truncate" title="${esc(dbPath)}">${esc(dbPath)}</div>
                          </div>
                          <div class="codex-settings-row-ctrl" style="display:flex;align-items:center;gap:8px;">
                            <span class="mono muted" style="font-size:12px;">${esc(sizeText)}</span>
                            <button type="button" class="btn btn-ghost btn-sm" data-cs-goto-plugin="${esc(p.id)}">管理 →</button>
                          </div>
                        </div>
                      `;
                    })
                    .join('')
            }
          </div>
        </section>

        <section class="codex-settings-section">
          <h3 class="codex-settings-section-title">轻量工具与日志审计</h3>
          <div class="codex-settings-list">
            <div class="codex-settings-row">
              <div class="codex-settings-row-info">
                <div class="codex-settings-row-title">导出脱敏配置 JSON</div>
                <div class="codex-settings-row-desc">导出核心平台脱敏配置快照，自动剔除密钥与密码</div>
              </div>
              <div class="codex-settings-row-ctrl">
                <button type="button" class="btn btn-tonal btn-sm" id="btnExportConfig">导出 JSON</button>
              </div>
            </div>

            <div class="codex-settings-row">
              <div class="codex-settings-row-info">
                <div class="codex-settings-row-title">全站异常与操作审计记录</div>
                <div class="codex-settings-row-desc">在日志中心查看按模块筛选的操作审计、安全攻击拦截与实时异常流</div>
              </div>
              <div class="codex-settings-row-ctrl">
                <button type="button" class="btn btn-tonal btn-sm" id="btnGoAuditLogs">前往日志中心 ↗</button>
              </div>
            </div>
          </div>
        </section>
      </div>
    `;

    bindEvents();
    scrollParent.scrollTop = prevScroll;
  }

  function bindEvents() {
    hostEl.querySelector('#btnRetryBackupStatus')?.addEventListener('click', () => fetchBackupStatus());
    hostEl.querySelector('#btnRefreshBackup')?.addEventListener('click', () => fetchBackupStatus({ silent: true }));
    hostEl.querySelector('#btnBackupGoPluginCenter')?.addEventListener('click', () => navigateTo('plugins'));
    hostEl.querySelectorAll('[data-cs-goto-plugin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.getAttribute('data-cs-goto-plugin') || '';
        navigateTo('plugins', pid ? { pluginId: pid } : null);
      });
    });

    hostEl.querySelector('#btnExportConfig')?.addEventListener('click', async () => {
      try {
        const exported = await apiGet('/api/export-config');
        const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `homenet-hub-export-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast('已导出脱敏配置备份文件', 'ok');
      } catch (err) {
        toast(err?.message || '导出配置失败', 'danger');
      }
    });

    hostEl.querySelector('#btnGoAuditLogs')?.addEventListener('click', () => {
      navigateTo('logs', { tab: 'audits' });
    });

    hostEl.querySelector('#bkSnapLabel')?.addEventListener('input', (e) => {
      snapLabel = e.target.value;
    });
    hostEl.querySelector('#bkEncryptToggle')?.addEventListener('change', (e) => {
      snapEncrypt = Boolean(e.target.checked);
      if (!snapEncrypt) {
        snapPassphrase = '';
        snapPassVisible = false;
      }
      render({ preserveScroll: true });
      if (snapEncrypt) hostEl.querySelector('#bkSnapPassphrase')?.focus();
    });
    hostEl.querySelector('#bkSnapPassphrase')?.addEventListener('input', (e) => {
      snapPassphrase = e.target.value;
    });
    hostEl.querySelector('#btnToggleSnapPassVis')?.addEventListener('click', () => {
      snapPassVisible = !snapPassVisible;
      const input = hostEl.querySelector('#bkSnapPassphrase');
      const btn = hostEl.querySelector('#btnToggleSnapPassVis');
      if (input) input.type = snapPassVisible ? 'text' : 'password';
      if (btn) {
        btn.textContent = snapPassVisible ? '隐藏' : '显示';
        btn.setAttribute('aria-label', snapPassVisible ? '隐藏口令' : '显示口令');
      }
    });
    hostEl.querySelector('#bkCreateSnapForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      handleCreateSnapshot(false);
    });
    hostEl.querySelector('#btnCreateDownloadSnap')?.addEventListener('click', () => {
      handleCreateSnapshot(true);
    });

    hostEl.querySelector('#bkScheduleEnabled')?.addEventListener('change', (e) => {
      scheduleDraft.enabled = Boolean(e.target.checked);
      hostEl.querySelector('#bkScheduleFields')?.classList.toggle('is-dimmed', !scheduleDraft.enabled);
    });
    hostEl.querySelector('#bkScheduleFreq')?.addEventListener('change', (e) => {
      scheduleDraft.frequency = e.target.value;
    });
    hostEl.querySelector('#bkScheduleHour')?.addEventListener('change', (e) => {
      scheduleDraft.hour = Number(e.target.value);
    });
    hostEl.querySelector('#bkScheduleRetention')?.addEventListener('input', (e) => {
      scheduleDraft.retentionCount = e.target.value;
    });
    hostEl.querySelector('#bkScheduleForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      handleSaveSchedule();
    });

    const uploadInput = hostEl.querySelector('#bkUploadFileInput');
    hostEl.querySelector('#btnUploadRestore')?.addEventListener('click', () => {
      uploadInput?.click();
    });
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      uploadInput.value = '';
      if (file) handleUploadRestoreFile(file);
    });

    hostEl.querySelectorAll('[data-bk-download]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-bk-download');
        const fname = btn.getAttribute('data-bk-filename') || '';
        triggerSnapshotDownload(id, fname);
        toast('正在下载快照归档文件…', 'info');
      });
    });
    hostEl.querySelectorAll('[data-bk-restore]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-bk-restore');
        if (id) openSnapshotRestorePreview(id);
      });
    });
    hostEl.querySelectorAll('[data-bk-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pendingDeleteId = btn.getAttribute('data-bk-del');
        render({ preserveScroll: true });
      });
    });
    hostEl.querySelectorAll('[data-bk-del-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pendingDeleteId = null;
        render({ preserveScroll: true });
      });
    });
    hostEl.querySelectorAll('[data-bk-del-confirm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-bk-del-confirm');
        if (id) handleDeleteSnapshot(id);
      });
    });

    const closeRestorePanel = () => {
      if (restoreState?.restoring) return;
      restoreState = null;
      render({ preserveScroll: true });
    };
    hostEl.querySelector('#btnCloseRestorePanel')?.addEventListener('click', closeRestorePanel);
    hostEl.querySelector('#btnCancelRestore')?.addEventListener('click', closeRestorePanel);
    hostEl.querySelector('#bkRestorePassInput')?.addEventListener('input', (e) => {
      if (restoreState) restoreState.passphrase = e.target.value;
    });
    hostEl.querySelector('#btnToggleRestorePassVis')?.addEventListener('click', () => {
      if (!restoreState) return;
      restoreState.passVisible = !restoreState.passVisible;
      const input = hostEl.querySelector('#bkRestorePassInput');
      const btn = hostEl.querySelector('#btnToggleRestorePassVis');
      if (input) input.type = restoreState.passVisible ? 'text' : 'password';
      if (btn) {
        btn.textContent = restoreState.passVisible ? '隐藏' : '显示';
        btn.setAttribute('aria-label', restoreState.passVisible ? '隐藏口令' : '显示口令');
      }
    });
    hostEl.querySelector('#bkRestorePassForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!restoreState) return;
      const val = hostEl.querySelector('#bkRestorePassInput')?.value || '';
      if (!val) {
        toast('请输入快照解密口令', 'warn');
        hostEl.querySelector('#bkRestorePassInput')?.focus();
        return;
      }
      runRestorePreview({ passphrase: val });
    });
    hostEl.querySelector('#btnCopyRestoreHash')?.addEventListener('click', () => {
      const fullSha = restoreState?.preview?.sha256 || restoreState?.snapshotMeta?.sha256;
      if (fullSha) copyText(fullSha, '已复制完整 SHA-256 校验值');
    });
    hostEl.querySelector('#bkRestoreConfirmCheck')?.addEventListener('change', (e) => {
      if (!restoreState) return;
      restoreState.confirmed = Boolean(e.target.checked);
      const execBtn = hostEl.querySelector('#btnExecRestore');
      if (execBtn) execBtn.disabled = !restoreState.confirmed || restoreState.restoring;
    });
    hostEl.querySelector('#btnExecRestore')?.addEventListener('click', () => {
      handleExecuteRestore();
    });
  }

  render();
  fetchBackupStatus();

  return () => {
    destroyed = true;
  };
}
