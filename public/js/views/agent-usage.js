/**
 * HomeNet Hub — 💬 Chat · 模型与额度 (#/agent-usage)
 * Dynamic Multi-Provider Adaptive Quota Cards Wall + Legacy Gateway Usage View Switcher
 */

import { apiGet } from '../api.js';
import { esc, fmtRelative, toast } from '../components.js';
import {
  ensureModelGatewayStyles,
  renderDynamicQuotaWallHtml,
} from '../components/model-gateway-panel.js';
import { renderAgentHubView } from './agent-chat.js?v=20261213v159';

function openModelGatewaySettings(ctx) {
  try {
    sessionStorage.setItem('settingsInitialTab', 'model-gateway');
  } catch {
    // ignore storage errors
  }
  if (typeof ctx?.openSettings === 'function') {
    ctx.openSettings({ tab: 'model-gateway' });
    return;
  }
  window.location.hash = '#/settings?tab=model-gateway';
}

export async function renderView(hostEl, ctx = {}) {
  ensureModelGatewayStyles();

  let destroyed = false;
  const initialRouteTab = String(ctx?.store?.get?.()?.routeParams?.tab || '').trim().toLowerCase();
  let activeMode = initialRouteTab === 'models' ? 'legacy' : 'quotas';
  let days = 30;
  let loading = false;
  let refreshing = false;
  let error = '';
  let quotaData = null;

  let legacyMounted = false;
  let legacyCleanup = null;

  function cleanupLegacy() {
    legacyMounted = false;
    if (typeof legacyCleanup === 'function') {
      try {
        legacyCleanup();
      } catch {
        // ignore cleanup error
      }
      legacyCleanup = null;
    }
  }

  async function mountLegacyView() {
    const legacyHost = hostEl.querySelector('#mgLegacyUsageHost');
    if (!legacyHost || legacyMounted) return;
    legacyMounted = true;
    try {
      const cleanup = await renderAgentHubView(legacyHost, ctx, { mode: 'usage' });
      if (destroyed) {
        if (typeof cleanup === 'function') cleanup();
        return;
      }
      if (typeof cleanup === 'function') {
        legacyCleanup = cleanup;
      }
    } catch (err) {
      if (!destroyed) {
        legacyMounted = false;
        toast(err?.message || '加载经典模型管理视图失败', 'danger');
      }
    }
  }

  async function fetchQuotas({ forceRefresh = false } = {}) {
    if (forceRefresh) refreshing = true;
    else loading = true;
    error = '';
    renderQuotasContent();

    try {
      const qs = new URLSearchParams({
        days: String(days),
        refresh: forceRefresh ? '1' : '0',
      });
      const res = await apiGet(`/api/model-gateway/quotas?${qs.toString()}`);
      if (destroyed) return;
      quotaData = res || {};
      error = '';
      if (forceRefresh) {
        toast('已刷新全部模型 Provider 实时额度', 'ok');
      }
    } catch (err) {
      if (destroyed) return;
      error = err?.message || '加载实时模型额度失败';
      if (forceRefresh) toast(error, 'danger');
    } finally {
      loading = false;
      refreshing = false;
      if (!destroyed) renderQuotasContent();
    }
  }

  function renderQuotasContent() {
    if (destroyed || activeMode !== 'quotas') return;
    const wallHost = hostEl.querySelector('#mgQuotaWallBody');
    const syncEl = hostEl.querySelector('#mgUsageSyncMeta');
    const refreshBtn = hostEl.querySelector('#mgBtnRefreshQuotas');

    if (refreshBtn) {
      refreshBtn.disabled = loading || refreshing;
      refreshBtn.textContent = refreshing ? '刷新中…' : '↻ 刷新额度';
    }
    if (syncEl) {
      syncEl.textContent = quotaData?.fetchedAt
        ? `最近同步：${fmtRelative(quotaData.fetchedAt)}${quotaData.cached ? ' (缓存)' : ' (实时)'}`
        : '实时拉取各已启用 Provider 余额、预算与本地 Token 计量';
    }

    if (!wallHost) return;
    wallHost.innerHTML = renderDynamicQuotaWallHtml(quotaData, {
      days,
      loading: loading && !quotaData,
      error,
      showBreakdown: true,
    });

    wallHost.querySelectorAll('[data-mg-open-gateway]').forEach((btn) => {
      btn.addEventListener('click', () => openModelGatewaySettings(ctx));
    });
    wallHost.querySelectorAll('[data-mg-refresh-quota]').forEach((btn) => {
      btn.addEventListener('click', () => fetchQuotas({ forceRefresh: true }));
    });
  }

  function renderShell() {
    if (destroyed) return;
    const isQuotas = activeMode === 'quotas';

    hostEl.innerHTML = `
      <div class="mg-usage-page">
        <header class="mg-usage-header">
          <div class="mg-usage-title-wrap">
            <div class="mg-usage-title">
              <span>模型与实时额度大盘</span>
              <div class="mg-subtabs" role="tablist" aria-label="模型与额度视图切换">
                <button type="button" role="tab" class="mg-subtab ${isQuotas ? 'active' : ''}" data-usage-mode="quotas" aria-selected="${isQuotas}">
                  <span>多协议额度墙</span>
                </button>
                <button type="button" role="tab" class="mg-subtab ${!isQuotas ? 'active' : ''}" data-usage-mode="legacy" aria-selected="${!isQuotas}">
                  <span>模型列表与历史统计</span>
                </button>
              </div>
            </div>
            <div class="mg-usage-sub" id="mgUsageSyncMeta">
              ${
                quotaData?.fetchedAt
                  ? `最近同步：${esc(fmtRelative(quotaData.fetchedAt))}${quotaData.cached ? ' (缓存)' : ' (实时)'}`
                  : '实时拉取各已启用 Provider 余额、预算与本地 Token 计量'
              }
            </div>
          </div>

          <div class="mg-usage-controls">
            ${
              isQuotas
                ? `
              <div class="mg-subtabs" role="group" aria-label="统计周期">
                ${[7, 30, 90]
                  .map(
                    (d) =>
                      `<button type="button" class="mg-subtab ${days === d ? 'active' : ''}" data-mg-days="${d}">${d}天</button>`
                  )
                  .join('')}
              </div>
              <button type="button" class="btn btn-tonal btn-sm" id="mgBtnRefreshQuotas" ${loading || refreshing ? 'disabled' : ''}>
                ${refreshing ? '刷新中…' : '↻ 刷新额度'}
              </button>
            `
                : ''
            }
            <button type="button" class="btn btn-primary btn-sm" id="mgBtnManageGateway">管理模型网关 →</button>
          </div>
        </header>

        ${
          isQuotas
            ? `<div id="mgQuotaWallBody" style="display:flex;flex-direction:column;gap:14px;"></div>`
            : `<div id="mgLegacyUsageHost" class="mg-legacy-host"></div>`
        }
      </div>
    `;

    hostEl.querySelectorAll('[data-usage-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.getAttribute('data-usage-mode');
        if (!nextMode || nextMode === activeMode) return;
        if (activeMode === 'legacy') cleanupLegacy();
        activeMode = nextMode;
        renderShell();
        if (activeMode === 'quotas') {
          if (!quotaData) fetchQuotas({ forceRefresh: false });
          else renderQuotasContent();
        } else {
          mountLegacyView();
        }
      });
    });

    hostEl.querySelectorAll('[data-mg-days]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextDays = Number(btn.getAttribute('data-mg-days') || 30);
        if (!Number.isFinite(nextDays) || nextDays === days) return;
        days = nextDays;
        hostEl.querySelectorAll('[data-mg-days]').forEach((b) => {
          b.classList.toggle('active', Number(b.getAttribute('data-mg-days')) === days);
        });
        fetchQuotas({ forceRefresh: false });
      });
    });

    hostEl.querySelector('#mgBtnRefreshQuotas')?.addEventListener('click', () => {
      fetchQuotas({ forceRefresh: true });
    });

    hostEl.querySelector('#mgBtnManageGateway')?.addEventListener('click', () => {
      openModelGatewaySettings(ctx);
    });
  }

  renderShell();
  if (activeMode === 'quotas') {
    fetchQuotas({ forceRefresh: false });
  } else {
    mountLegacyView();
  }

  return () => {
    destroyed = true;
    cleanupLegacy();
  };
}
