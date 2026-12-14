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
  let activeMode = initialRouteTab === 'quotas' ? 'quotas' : 'legacy';
  let days = 30;
  let modelSortBy = 'tokens';
  let loading = false;
  let refreshing = false;
  let error = '';
  let quotaData = null;

  function getSyncMetaText() {
    if (activeMode === 'legacy') {
      return '实时展示官方账户额度、模型路由状态、近期调用趋势与角色消耗分布';
    }
    return quotaData?.fetchedAt
      ? `最近同步：${fmtRelative(quotaData.fetchedAt)}${quotaData.cached ? ' (缓存)' : ' (实时)'}`
      : '实时拉取各已启用 Provider 余额、预算与本地 Token 计量';
  }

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

  function wireAnalyticsInteractions(wallHost) {
    if (!wallHost) return;

    wallHost.querySelectorAll('[data-mg-model-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSort = btn.getAttribute('data-mg-model-sort') === 'requests' ? 'requests' : 'tokens';
        if (nextSort === modelSortBy) return;
        modelSortBy = nextSort;
        renderQuotasContent();
      });
    });

    const dailyReadout = wallHost.querySelector('#mgDailyHoverReadout');
    if (dailyReadout) {
      const defaultDailyText = dailyReadout.getAttribute('data-default-text') || dailyReadout.textContent || '';
      const dayHits = wallHost.querySelectorAll('.mg-day-hit[data-mg-day-idx]');
      const clearDayActive = () => {
        wallHost.querySelectorAll('.mg-day-bar-group.is-active').forEach((g) => g.classList.remove('is-active'));
        dailyReadout.textContent = defaultDailyText;
        dailyReadout.classList.remove('is-hovered');
      };
      dayHits.forEach((hit) => {
        const activate = () => {
          const idx = hit.getAttribute('data-mg-day-idx');
          wallHost.querySelectorAll('.mg-day-bar-group.is-active').forEach((g) => g.classList.remove('is-active'));
          wallHost.querySelector(`.mg-day-bar-group[data-mg-day-idx="${idx}"]`)?.classList.add('is-active');
          const dDate = hit.getAttribute('data-date') || '';
          const dTotal = hit.getAttribute('data-total') || '0';
          const dPrompt = hit.getAttribute('data-prompt') || '0';
          const dComp = hit.getAttribute('data-completion') || '0';
          const dReqs = hit.getAttribute('data-requests') || '0';
          dailyReadout.textContent = `${dDate} · ${dTotal} tok（输入 ${dPrompt} / 输出 ${dComp}）· ${dReqs} 次`;
          dailyReadout.classList.add('is-hovered');
        };
        hit.addEventListener('mouseenter', activate);
        hit.addEventListener('focus', activate);
        hit.addEventListener('mouseleave', clearDayActive);
        hit.addEventListener('blur', clearDayActive);
      });
    }

    const donutCenter = wallHost.querySelector('#mgRoleDonutCenter');
    const donutSvg = wallHost.querySelector('.mg-donut-svg');
    if (donutCenter && donutSvg) {
      const valEl = donutCenter.querySelector('.mg-donut-center-val');
      const subEl = donutCenter.querySelector('.mg-donut-center-sub');
      const capEl = donutCenter.querySelector('.mg-donut-center-cap');
      const defVal = donutCenter.getAttribute('data-default-val') || '';
      const defSub = donutCenter.getAttribute('data-default-sub') || '';
      const defCap = donutCenter.getAttribute('data-default-cap') || '';

      const setRoleActive = (idx) => {
        const hasIdx = idx !== null && idx !== undefined && idx !== '';
        donutSvg.classList.toggle('has-hover', hasIdx);
        wallHost.querySelectorAll('[data-mg-role-idx]').forEach((el) => {
          el.classList.toggle('is-active', hasIdx && el.getAttribute('data-mg-role-idx') === String(idx));
        });
        if (!hasIdx) {
          if (valEl) valEl.textContent = defVal;
          if (subEl) subEl.textContent = defSub;
          if (capEl) capEl.textContent = defCap;
          return;
        }
        const src =
          wallHost.querySelector(`.mg-role-row[data-mg-role-idx="${idx}"]`) ||
          wallHost.querySelector(`.mg-donut-seg[data-mg-role-idx="${idx}"]`);
        if (src) {
          if (valEl) valEl.textContent = src.getAttribute('data-role-tokens') || defVal;
          if (subEl) subEl.textContent = `${src.getAttribute('data-role-pct') || '0%'} · ${src.getAttribute('data-role-reqs') || '0'} 次`;
          if (capEl) capEl.textContent = src.getAttribute('data-role-name') || defCap;
        }
      };

      wallHost.querySelectorAll('[data-mg-role-idx]').forEach((el) => {
        const idx = el.getAttribute('data-mg-role-idx');
        el.addEventListener('mouseenter', () => setRoleActive(idx));
        el.addEventListener('mouseleave', () => setRoleActive(null));
      });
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
      syncEl.textContent = getSyncMetaText();
    }

    if (!wallHost) return;
    wallHost.innerHTML = renderDynamicQuotaWallHtml(quotaData, {
      days,
      loading: loading && !quotaData,
      error,
      showBreakdown: true,
      modelSortBy,
    });

    wallHost.querySelectorAll('[data-mg-open-gateway]').forEach((btn) => {
      btn.addEventListener('click', () => openModelGatewaySettings(ctx));
    });
    wallHost.querySelectorAll('[data-mg-refresh-quota]').forEach((btn) => {
      btn.addEventListener('click', () => fetchQuotas({ forceRefresh: true }));
    });
    wireAnalyticsInteractions(wallHost);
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
                <button type="button" role="tab" class="mg-subtab ${!isQuotas ? 'active' : ''}" data-usage-mode="legacy" aria-selected="${!isQuotas}">
                  <span>实时额度与模型总览</span>
                </button>
                <button type="button" role="tab" class="mg-subtab ${isQuotas ? 'active' : ''}" data-usage-mode="quotas" aria-selected="${isQuotas}">
                  <span>多协议额度墙</span>
                </button>
              </div>
            </div>
            <div class="mg-usage-sub" id="mgUsageSyncMeta">${esc(getSyncMetaText())}</div>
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
