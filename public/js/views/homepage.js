/**
 * HomeNet Hub — Homepage Portal View (gethomepage/homepage classic layout + management layer)
 * Backed by GET/PUT /api/portal (optimistic revision lock), GET /api/iconhub/icons,
 * and GET /api/openlucky/overview (paired reverse-proxy rules import).
 */

import { apiGet, apiPut } from '../api.js';
import { esc, safeUrl, toast, openDrawer, closeDrawer, openModal, closeModal, confirmAction } from '../components.js';
import {
  OPENLUCKY_PREFILL_KEY,
  HOMEPAGE_FOCUS_KEY,
  normalizeDomainHost,
  findBestIconMatch,
  syncGatewayRouteFields,
} from '../hub-linkage.js';

function genId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function hostFromHref(href) {
  try {
    return new URL(href).host;
  } catch {
    return href || '';
  }
}

function normalizeUrlKey(href) {
  try {
    const u = new URL(href);
    const path = u.pathname.replace(/\/+$/, '');
    return `${u.protocol}//${u.host.toLowerCase()}${path}`;
  } catch {
    return String(href || '').trim().toLowerCase();
  }
}

function monogramFor(name) {
  const clean = String(name || '?').trim();
  return clean.slice(0, 2).toUpperCase() || '?';
}

function attachImgFallback(rootEl, selector = 'img[data-fallback-text]', fallbackClass = 'hp-tile-monogram') {
  rootEl.querySelectorAll(selector).forEach((img) => {
    img.addEventListener('error', () => {
      const fb = document.createElement('span');
      fb.className = fallbackClass;
      fb.setAttribute('aria-hidden', 'true');
      fb.textContent = monogramFor(img.getAttribute('data-fallback-text') || img.alt);
      img.replaceWith(fb);
    });
  });
}

const SVG_SEARCH = `<svg class="hp-search-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="7.2" cy="7.2" r="4.8" stroke="currentColor" stroke-width="1.5"/><path d="M11 11l3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
const SVG_STAR_FILLED = `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 1.5l1.95 3.95 4.36.63-3.15 3.07.74 4.34L8 11.44l-3.9 2.05.74-4.34L1.69 6.08l4.36-.63L8 1.5z"/></svg>`;
const SVG_STAR_OUTLINE = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8l1.82 3.69 4.07.59-2.95 2.87.7 4.05L8 11.09 4.36 13l.7-4.05-2.95-2.87 4.07-.59L8 1.8z"/></svg>`;
const SVG_IMAGE = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2"/><circle cx="5.7" cy="6" r="1.1" fill="currentColor" stroke="none"/><path d="M2.5 11.5l3.1-3.1a1 1 0 0 1 1.4 0l2.1 2.1 1.4-1.4a1 1 0 0 1 1.4 0l1.6 1.6"/></svg>`;
const SVG_EDIT = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.2 2.4a1.6 1.6 0 0 1 2.26 2.26L6 12.1 2.7 13l.9-3.3 7.6-7.3z"/></svg>`;
const SVG_DELETE = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`;
const SVG_REFRESH = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.62"/><path d="M13.5 2.8v2.7h-2.7"/></svg>`;
const SVG_CHEVRON_DOWN = `<svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true"><path d="M2.75 4.5L6 7.75L9.25 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const SVG_CHECK = `<svg viewBox="0 0 14 14" width="14" height="14" fill="none" aria-hidden="true"><path d="M3 7.3L5.7 10L11 4.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const SVG_GLOBE = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M2.3 8h11.4M8 2c1.7 1.6 2.6 3.7 2.6 6S9.7 12.4 8 14C6.3 12.4 5.4 10.3 5.4 8S6.3 3.6 8 2z"/></svg>`;

export async function renderView(hostEl, ctx) {
  let destroyed = false;
  let portal = { revision: 0, groups: [{ id: 'default', name: '常用服务' }], services: [] };
  let iconList = [];
  let olPairs = [];
  let olPairByDomain = new Map();
  let gwByDomain = new Map();
  let serviceStatuses = {};
  let statusLoaded = false;
  let statusChecking = false;
  let focusedServiceId = '';
  let focusHighlightTimer = null;
  let activeGroupId = 'all';
  let searchQuery = '';
  let pinnedOnly = false;
  let manageMode = false;
  let saving = false;
  let dismissedWarning = false;

  // Drag-and-drop transient state (active only in Management Mode)
  let dragServiceId = null;
  let dropTargetServiceId = null;
  let dropPosition = 'before';
  let dropTargetGroupId = null;
  let justDragged = false;

  function isPluginEnabled(pluginId) {
    const enabledIds = ctx?.getPluginsBootstrap?.()?.enabledPluginIds;
    if (!Array.isArray(enabledIds)) return true;
    return enabledIds.includes(pluginId);
  }

  function syncStoreSummary() {
    ctx.store.set({ portalSummary: { total: portal.services?.length || 0 } });
  }

  async function loadData() {
    const iconhubEnabled = isPluginEnabled('iconhub');
    const openluckyEnabled = isPluginEnabled('openlucky');
    const gatewayEnabled = isPluginEnabled('gateway');
    const [pRes, iRes, olRes, gwRes] = await Promise.allSettled([
      apiGet('/api/portal'),
      iconhubEnabled ? apiGet('/api/iconhub/icons') : Promise.resolve(null),
      openluckyEnabled ? apiGet('/api/openlucky/overview') : Promise.resolve(null),
      gatewayEnabled ? apiGet('/api/gateway/routes') : Promise.resolve(null),
    ]);
    if (destroyed) return;

    if (pRes.status === 'fulfilled' && pRes.value) {
      portal = {
        revision: Number.isInteger(pRes.value.revision) ? pRes.value.revision : 0,
        groups: Array.isArray(pRes.value.groups) && pRes.value.groups.length
          ? pRes.value.groups
          : [{ id: 'default', name: '常用服务' }],
        services: Array.isArray(pRes.value.services) ? pRes.value.services : [],
        sourceWarning: pRes.value.sourceWarning || '',
      };
      if (activeGroupId !== 'all' && !portal.groups.some((g) => g.id === activeGroupId)) {
        activeGroupId = 'all';
      }
      syncStoreSummary();
    }

    if (iconhubEnabled && iRes.status === 'fulfilled' && Array.isArray(iRes.value?.icons)) {
      iconList = iRes.value.icons;
      ctx.store.set({ iconhubSummary: { total: iconList.length } });
    } else {
      iconList = [];
    }

    olPairs = [];
    olPairByDomain = new Map();
    if (openluckyEnabled && olRes.status === 'fulfilled' && olRes.value) {
      const rawPairs = Array.isArray(olRes.value.pairedDomains) ? olRes.value.pairedDomains : [];
      if (rawPairs.length) {
        for (const p of rawPairs) {
          const dom = normalizeDomainHost(p?.domain);
          if (!dom || dom.includes('*')) continue;
          olPairByDomain.set(dom, p);
          olPairs.push({ ...p, domain: dom });
        }
      } else if (Array.isArray(olRes.value.webRules)) {
        const tmp = new Map();
        for (const r of olRes.value.webRules) {
          const dom = normalizeDomainHost(r?.domain || r?.host);
          if (!dom || dom.includes('*')) continue;
          if (!tmp.has(dom)) tmp.set(dom, { domain: dom, defaultRule: null, homeRule: null, groupName: '' });
          const entry = tmp.get(dom);
          const lst = String(r.listener || r.listenerName || '').toLowerCase();
          if (lst.includes('home') || lst === 'lan') entry.homeRule = r;
          else entry.defaultRule = r;
        }
        for (const [dom, p] of tmp.entries()) {
          olPairByDomain.set(dom, p);
          olPairs.push(p);
        }
      }
    }

    gwByDomain = new Map();
    if (gatewayEnabled && gwRes.status === 'fulfilled' && gwRes.value) {
      for (const rt of Array.isArray(gwRes.value.routes) ? gwRes.value.routes : []) {
        const dom = normalizeDomainHost(rt?.domain);
        if (dom) gwByDomain.set(dom, rt);
      }
    }

    renderShell();
    consumeHomepageFocus();
    // Non-blocking async probe for real-time online status dots
    loadPortalStatuses();
  }

  function getServiceStatusMeta(serviceId) {
    const st = serviceStatuses && serviceId ? serviceStatuses[serviceId] : null;
    if (!statusLoaded && !st) {
      return { cls: 'is-pending', title: '检测在线状态中…' };
    }
    if (st && st.online === true) {
      const ms = Number(st.latencyMs);
      const label = Number.isFinite(ms) && ms > 0 ? `在线 · ${ms}ms` : '在线';
      return { cls: 'is-online', title: label };
    }
    if (st && st.online === false) {
      return { cls: 'is-offline', title: '离线或不可达' };
    }
    return { cls: 'is-pending', title: '检测在线状态中…' };
  }

  function updateRefreshBtnVisual() {
    const btn = hostEl.querySelector('#hpRefreshStatusBtn');
    if (!btn) return;
    btn.classList.toggle('is-spinning', statusChecking);
    btn.disabled = statusChecking;
  }

  function applyStatusDots() {
    hostEl.querySelectorAll('[data-status-dot]').forEach((dot) => {
      const svcId = dot.getAttribute('data-status-dot') || '';
      const meta = getServiceStatusMeta(svcId);
      dot.className = `hp-status-dot ${meta.cls}`;
      dot.title = meta.title;
      dot.setAttribute('aria-label', meta.title);
    });
  }

  async function loadPortalStatuses({ refresh = false } = {}) {
    if (destroyed) return;
    if (statusChecking && !refresh) return;
    statusChecking = true;
    updateRefreshBtnVisual();
    try {
      const endpoint = refresh ? '/api/portal/status?refresh=1' : '/api/portal/status';
      const res = await apiGet(endpoint);
      if (destroyed) return;
      if (res && typeof res.statuses === 'object' && res.statuses !== null) {
        serviceStatuses = res.statuses;
      }
      statusLoaded = true;
      applyStatusDots();
    } catch {
      // silent non-blocking probe error
    } finally {
      statusChecking = false;
      if (!destroyed) updateRefreshBtnVisual();
    }
  }

  function jumpToOpenLuckyEdit(host) {
    if (!host || !isPluginEnabled('openlucky')) return;
    try {
      sessionStorage.setItem(OPENLUCKY_PREFILL_KEY, JSON.stringify({ editDomain: host }));
    } catch {}
    ctx.navigate('openlucky');
  }

  function jumpToOpenLuckyCreateFromService(svc) {
    if (!svc || !isPluginEnabled('openlucky')) return;
    try {
      sessionStorage.setItem(
        OPENLUCKY_PREFILL_KEY,
        JSON.stringify({
          serviceName: svc.name || '',
          target: svc.href || '',
          icon: svc.icon || '',
          portalServiceId: svc.id || '',
          groupId: svc.groupId || '',
          description: svc.description || '',
          pinned: svc.pinned !== false,
        })
      );
    } catch {}
    ctx.navigate('openlucky');
  }

  function consumeHomepageFocus() {
    let raw = null;
    try {
      raw = sessionStorage.getItem(HOMEPAGE_FOCUS_KEY);
      if (raw) sessionStorage.removeItem(HOMEPAGE_FOCUS_KEY);
    } catch {
      raw = null;
    }
    if (!raw || destroyed) return;
    let payload = null;
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = { serviceId: raw };
    }
    const targetId = String(payload?.serviceId || '').trim();
    const targetDom = normalizeDomainHost(payload?.domain || '');
    const matched = (portal.services || []).find(
      (s) => (targetId && s.id === targetId) || (targetDom && normalizeDomainHost(s.href) === targetDom)
    );
    if (!matched) return;

    focusedServiceId = matched.id;
    if (activeGroupId !== 'all' && activeGroupId !== matched.groupId) {
      activeGroupId = 'all';
    }
    if (pinnedOnly && !matched.pinned) {
      pinnedOnly = false;
    }
    if (searchQuery) {
      searchQuery = '';
    }
    renderShell();

    setTimeout(() => {
      if (destroyed) return;
      const tileEl = hostEl.querySelector(`.hp-tile[data-service-id="${CSS.escape(matched.id)}"]`);
      if (tileEl) {
        tileEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        tileEl.classList.add('is-focused-highlight');
        if (focusHighlightTimer) clearTimeout(focusHighlightTimer);
        focusHighlightTimer = setTimeout(() => {
          focusedServiceId = '';
          tileEl.classList.remove('is-focused-highlight');
        }, 3200);
      }
    }, 60);
  }

  async function persistPortal(nextPortal, successMsg = '已保存 Homepage 配置', { refreshStatus = false } = {}) {
    if (saving) return false;
    saving = true;
    try {
      const saved = await apiPut('/api/portal', {
        revision: nextPortal.revision,
        groups: nextPortal.groups,
        services: nextPortal.services,
      });
      if (destroyed) return true;
      portal = {
        revision: saved.revision,
        groups: saved.groups,
        services: saved.services,
        sourceWarning: '',
      };
      if (activeGroupId !== 'all' && !portal.groups.some((g) => g.id === activeGroupId)) {
        activeGroupId = 'all';
      }
      syncStoreSummary();
      if (successMsg) toast(successMsg, 'ok');
      renderShell();
      if (refreshStatus) {
        loadPortalStatuses({ refresh: true });
      }
      return true;
    } catch (err) {
      if (err?.status === 409) {
        toast('配置已在其他标签页更新，正在重新拉取最新数据…', 'warn');
        await loadData();
      } else {
        toast(err?.message || '保存失败', 'danger');
      }
      return false;
    } finally {
      saving = false;
    }
  }

  /* --------------------------------------------------------------------------
   * Group & Service Mutations
   * -------------------------------------------------------------------------- */
  async function moveGroup(groupId, delta) {
    const idx = portal.groups.findIndex((g) => g.id === groupId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= portal.groups.length) return false;
    const nextGroups = [...portal.groups];
    const [moved] = nextGroups.splice(idx, 1);
    nextGroups.splice(nextIdx, 0, moved);
    return persistPortal({ ...portal, groups: nextGroups }, `已调整分组「${moved.name}」顺序`);
  }

  async function createGroup(rawName) {
    const name = String(rawName || '').trim();
    if (!name) {
      toast('请输入分组名称', 'warn');
      return false;
    }
    if (name.length > 40) {
      toast('分组名称最多 40 个字符', 'warn');
      return false;
    }
    if (portal.groups.length >= 30) {
      toast('最多支持 30 个分组', 'warn');
      return false;
    }
    if (portal.groups.some((g) => g.name.trim() === name)) {
      toast(`分组「${name}」已存在`, 'warn');
      return false;
    }
    const nextGroups = [...portal.groups, { id: genId('grp'), name }];
    return persistPortal({ ...portal, groups: nextGroups }, `已新建分组「${name}」`);
  }

  async function renameGroup(groupId, rawName) {
    const target = portal.groups.find((g) => g.id === groupId);
    if (!target) return false;
    const name = String(rawName || '').trim();
    if (!name) {
      toast('分组名称不能为空', 'warn');
      return false;
    }
    if (name.length > 40) {
      toast('分组名称最多 40 个字符', 'warn');
      return false;
    }
    if (name === target.name) return true;
    if (portal.groups.some((g) => g.id !== groupId && g.name.trim() === name)) {
      toast(`分组「${name}」已存在`, 'warn');
      return false;
    }
    const nextGroups = portal.groups.map((g) => (g.id === groupId ? { ...g, name } : g));
    return persistPortal({ ...portal, groups: nextGroups }, `已重命名为「${name}」`);
  }

  async function deleteGroup(groupId) {
    if (portal.groups.length <= 1) {
      toast('至少保留一个分组', 'warn');
      return false;
    }
    const target = portal.groups.find((g) => g.id === groupId);
    const fallbackGroup = portal.groups.find((g) => g.id !== groupId);
    if (!target || !fallbackGroup) return false;

    const svcCount = portal.services.filter((s) => s.groupId === groupId).length;
    const msg = svcCount
      ? `删除分组「${target.name}」后，该分组下的 ${svcCount} 项服务将自动迁移至「${fallbackGroup.name}」，确定继续吗？`
      : `确定删除空分组「${target.name}」吗？`;

    const yes = await confirmAction({
      title: '删除分组',
      message: msg,
      confirmLabel: svcCount ? '删除并迁移' : '确认删除',
      danger: true,
    });
    if (!yes) return false;

    const nextGroups = portal.groups.filter((g) => g.id !== groupId);
    const nextServices = portal.services.map((s) =>
      s.groupId === groupId ? { ...s, groupId: fallbackGroup.id } : s
    );
    if (activeGroupId === groupId) activeGroupId = 'all';
    return persistPortal(
      { ...portal, groups: nextGroups, services: nextServices },
      `已删除分组「${target.name}」`
    );
  }

  async function toggleServicePin(serviceId) {
    const svc = portal.services.find((s) => s.id === serviceId);
    if (!svc) return;
    const nextPinned = !svc.pinned;
    const nextServices = portal.services.map((s) =>
      s.id === serviceId ? { ...s, pinned: nextPinned } : s
    );
    await persistPortal(
      { ...portal, services: nextServices },
      nextPinned ? `已将「${svc.name}」固定到首页` : `已取消「${svc.name}」的首页固定`
    );
  }

  async function deleteService(serviceId) {
    const svc = portal.services.find((s) => s.id === serviceId);
    if (!svc) return false;
    const notes = [];
    if (isPluginEnabled('openlucky')) notes.push('OpenLucky 反代规则');
    if (isPluginEnabled('iconhub')) notes.push('IconHub 图标');
    const noteSuffix = notes.length ? `（不会影响${notes.join('或')}）` : '';
    const yes = await confirmAction({
      title: '删除服务入口',
      message: `确定从 Homepage 中移除「${svc.name}」吗？${noteSuffix}`,
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!yes) return false;
    const nextServices = portal.services.filter((s) => s.id !== serviceId);
    return persistPortal({ ...portal, services: nextServices }, `已删除「${svc.name}」`);
  }

  async function reorderOrMoveService(draggedId, targetGroupId, targetServiceId = null, position = 'before') {
    if (!draggedId || !targetGroupId) return;
    if (draggedId === targetServiceId) return;
    const oldIdx = portal.services.findIndex((s) => s.id === draggedId);
    if (oldIdx < 0) return;

    const dragged = portal.services[oldIdx];
    const remaining = portal.services.filter((s) => s.id !== draggedId);
    const updated = { ...dragged, groupId: targetGroupId };

    let insertIdx = remaining.length;
    if (targetServiceId) {
      const targetIdx = remaining.findIndex((s) => s.id === targetServiceId);
      if (targetIdx >= 0) {
        insertIdx = position === 'after' ? targetIdx + 1 : targetIdx;
      }
    } else {
      let lastInGroup = -1;
      for (let i = 0; i < remaining.length; i++) {
        if (remaining[i].groupId === targetGroupId) lastInGroup = i;
      }
      if (lastInGroup >= 0) {
        insertIdx = lastInGroup + 1;
      }
    }

    remaining.splice(insertIdx, 0, updated);

    const sameGroup = dragged.groupId === targetGroupId;
    const sameOrder =
      sameGroup &&
      remaining.length === portal.services.length &&
      remaining.every((s, idx) => s.id === portal.services[idx].id);
    if (sameOrder) return;

    const targetGroup = portal.groups.find((g) => g.id === targetGroupId);
    const msg = sameGroup
      ? `已更新「${dragged.name}」的位置`
      : `已将「${dragged.name}」移至「${targetGroup?.name || '目标分组'}」`;

    await persistPortal({ ...portal, services: remaining }, msg);
  }

  /* --------------------------------------------------------------------------
   * Drawer 1: IconHub Icon Picker Drawer
   * -------------------------------------------------------------------------- */
  function openIconPickerDrawer(serviceId) {
    const svc = portal.services.find((s) => s.id === serviceId);
    if (!svc) return;
    const iconhubEnabled = isPluginEnabled('iconhub');
    let q = '';
    let sourceFilter = 'all'; // all | custom | builtin

    openDrawer({
      title: `为「${svc.name}」选择图标`,
      width: 560,
      contentHtml: `
        <div class="hp-drawer-stack">
          <div class="hp-drawer-row">
            <input class="input" id="hpIconPickSearch" type="text" placeholder="搜索图标名称、分组或标识…" style="flex:1;" />
            ${
              iconhubEnabled
                ? `<button type="button" class="btn btn-tonal btn-sm" id="hpGoIconHubFromPicker">去 IconHub 上传</button>`
                : ''
            }
          </div>
          <div class="hp-icon-picker-meta">
            <div class="ios-segmented" role="tablist" aria-label="图标来源筛选">
              <button type="button" class="ios-seg-btn active" data-icon-src="all">全部 (${iconList.length})</button>
              <button type="button" class="ios-seg-btn" data-icon-src="custom">自定义 (${iconList.filter((i) => !i.builtin).length})</button>
              <button type="button" class="ios-seg-btn" data-icon-src="builtin">内置 (${iconList.filter((i) => i.builtin).length})</button>
            </div>
            <span class="mono" id="hpIconPickCount"></span>
          </div>
          <div class="icon-picker-grid" id="hpIconPickGrid"></div>
          <div class="hp-drawer-foot">
            <button type="button" class="btn btn-ghost btn-sm" id="hpClearIconBtn">清除图标（使用文字首字母）</button>
            <button type="button" class="btn btn-tonal btn-sm" id="hpCloseIconPickBtn">关闭</button>
          </div>
        </div>
      `,
      onMount(bodyEl) {
        const gridEl = bodyEl.querySelector('#hpIconPickGrid');
        const searchEl = bodyEl.querySelector('#hpIconPickSearch');
        const countEl = bodyEl.querySelector('#hpIconPickCount');

        const drawIcons = () => {
          const kw = q.trim().toLowerCase();
          const list = iconList.filter((i) => {
            if (sourceFilter === 'custom' && i.builtin) return false;
            if (sourceFilter === 'builtin' && !i.builtin) return false;
            if (!kw) return true;
            return (
              String(i.name || '').toLowerCase().includes(kw) ||
              String(i.slug || '').toLowerCase().includes(kw) ||
              String(i.category || '').toLowerCase().includes(kw)
            );
          });

          if (countEl) countEl.textContent = `${list.length} 项`;

          if (!list.length) {
            gridEl.innerHTML = `<div class="muted" style="grid-column:1/-1;text-align:center;padding:26px;">${
              iconhubEnabled
                ? '未找到匹配的图标'
                : 'IconHub 图标库插件未启用，当前可使用文字首字母图标'
            }</div>`;
            return;
          }

          gridEl.innerHTML = list
            .map((ic) => {
              const iconSrc = safeUrl(ic.url, { allowRelative: true });
              if (!iconSrc) return '';
              const selected = svc.icon === ic.url || (ic.legacyUrl && svc.icon === ic.legacyUrl);
              return `
                <button type="button" class="icon-picker-btn ${selected ? 'selected' : ''}" data-pick-icon-url="${esc(iconSrc)}" title="${esc(ic.name)} (${esc(ic.url)})">
                  <img src="${esc(iconSrc)}" alt="${esc(ic.name)}" data-fallback-text="${esc(ic.name)}" loading="lazy" />
                  <span>${esc(ic.name)}</span>
                </button>
              `;
            })
            .join('');

          attachImgFallback(gridEl, 'img[data-fallback-text]', 'hp-tile-monogram');

          gridEl.querySelectorAll('[data-pick-icon-url]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const nextUrl = btn.getAttribute('data-pick-icon-url') || '';
              const nextServices = portal.services.map((s) =>
                s.id === serviceId ? { ...s, icon: nextUrl } : s
              );
              const ok = await persistPortal(
                { ...portal, services: nextServices },
                `已更新「${svc.name}」的图标`
              );
              if (ok) {
                const host = normalizeDomainHost(svc.href);
                if (isPluginEnabled('gateway') && host && gwByDomain.has(host)) {
                  try {
                    const gwRes = await syncGatewayRouteFields(
                      host,
                      { icon: nextUrl, onlyIfExists: true },
                      gwByDomain.get(host)
                    );
                    if (gwRes?.route) gwByDomain.set(host, gwRes.route);
                  } catch {
                    // non-blocking sync
                  }
                }
                closeDrawer(false);
              }
            });
          });
        };

        bodyEl.querySelectorAll('[data-icon-src]').forEach((btn) => {
          btn.addEventListener('click', () => {
            sourceFilter = btn.getAttribute('data-icon-src') || 'all';
            bodyEl.querySelectorAll('[data-icon-src]').forEach((b) =>
              b.classList.toggle('active', b.getAttribute('data-icon-src') === sourceFilter)
            );
            drawIcons();
          });
        });

        searchEl?.addEventListener('input', () => {
          q = searchEl.value;
          drawIcons();
        });

        bodyEl.querySelector('#hpClearIconBtn')?.addEventListener('click', async () => {
          const nextServices = portal.services.map((s) =>
            s.id === serviceId ? { ...s, icon: '' } : s
          );
          const ok = await persistPortal(
            { ...portal, services: nextServices },
            `已清除「${svc.name}」的图标`
          );
          if (ok) {
            const host = normalizeDomainHost(svc.href);
            if (isPluginEnabled('gateway') && host && gwByDomain.has(host)) {
              try {
                const gwRes = await syncGatewayRouteFields(
                  host,
                  { icon: '', onlyIfExists: true },
                  gwByDomain.get(host)
                );
                if (gwRes?.route) gwByDomain.set(host, gwRes.route);
              } catch {
                // non-blocking
              }
            }
            closeDrawer(false);
          }
        });

        bodyEl.querySelector('#hpCloseIconPickBtn')?.addEventListener('click', () => closeDrawer(false));
        bodyEl.querySelector('#hpGoIconHubFromPicker')?.addEventListener('click', () => {
          closeDrawer(false);
          ctx.navigate('iconhub');
        });

        drawIcons();
        searchEl?.focus();
      },
    });
  }

  /* --------------------------------------------------------------------------
   * Drawer 2: Create / Edit Service Drawer (supports presetGroupId)
   * -------------------------------------------------------------------------- */
  function buildProxyDomainOptions(editing = null) {
    const existingHostsSet = new Set(
      portal.services
        .filter((s) => !editing || s.id !== editing.id)
        .map((s) => normalizeDomainHost(s.href))
        .filter(Boolean)
    );
    const byDomain = new Map();

    const addOrMerge = (rawDomain) => {
      const dom = normalizeDomainHost(rawDomain);
      if (!dom || dom.includes('*') || byDomain.has(dom)) return;
      const p = olPairByDomain.get(dom) || null;
      const gw = gwByDomain.get(dom) || null;
      const rawTitle = String(
        gw?.serviceName || p?.defaultRule?.name || p?.homeRule?.name || dom
      )
        .replace(/\s*[\(\[]?\s*(External|LAN|home|default)\s*[\)\]]?\s*$/i, '')
        .trim();
      const upstreamUrl = String(
        gw?.upstreamUrl || p?.defaultRule?.target || p?.homeRule?.target || ''
      ).trim();
      const enabled = gw
        ? Boolean(gw.enabled)
        : p
          ? Boolean(p.defaultRule?.enabled || p.homeRule?.enabled)
          : true;

      byDomain.set(dom, {
        domain: dom,
        title: rawTitle || dom,
        upstreamUrl,
        enabled,
        groupName: String(p?.groupName || '').trim(),
        icon: String(gw?.icon || '').trim(),
        hasGwRoute: Boolean(gw),
        hasOlPair: Boolean(p),
        alreadyInPortal: existingHostsSet.has(dom),
      });
    };

    for (const p of olPairs) addOrMerge(p.domain);
    for (const dom of gwByDomain.keys()) addOrMerge(dom);

    const editingSavedDomain = normalizeDomainHost(editing?.proxyDomain || '');
    if (editingSavedDomain && !byDomain.has(editingSavedDomain)) {
      byDomain.set(editingSavedDomain, {
        domain: editingSavedDomain,
        title: editing?.name || editingSavedDomain,
        upstreamUrl: '',
        enabled: editing?.useBackendProxy === true,
        groupName: '',
        icon: editing?.icon || '',
        hasGwRoute: false,
        hasOlPair: false,
        alreadyInPortal: false,
      });
    }

    return {
      list: Array.from(byDomain.values()),
      byDomain,
    };
  }

  function findIconRecord(iconUrl) {
    if (!iconUrl) return null;
    return (
      iconList.find((ic) => ic.url === iconUrl || (ic.legacyUrl && ic.legacyUrl === iconUrl)) ||
      null
    );
  }

  function openServiceIconModal({ currentIcon = '', serviceName = '', onSelect, onJumpIconHub } = {}) {
    const iconhubEnabled = isPluginEnabled('iconhub');
    const categories = Array.from(
      new Set(iconList.map((i) => String(i.category || '').trim()).filter(Boolean))
    );
    let activeCat = 'all';
    let query = '';

    openModal({
      title: '选择服务图标',
      width: 660,
      contentHtml: `
        <div class="hp-icon-modal-body">
          <div class="hp-icon-modal-toolbar">
            <div class="hp-icon-modal-search">
              ${SVG_SEARCH}
              <input id="hpIconModalSearch" type="text" placeholder="搜索图标名称、标识或分类…" autocomplete="off" />
            </div>
            <span class="hp-icon-modal-count mono" id="hpIconModalCount">${iconList.length} 个</span>
          </div>
          ${
            categories.length > 1
              ? `<div class="hp-icon-modal-cats" id="hpIconModalCats">
                  <button type="button" class="hp-cat-chip active" data-icon-cat="all">全部</button>
                  ${categories
                    .map((cat) => `<button type="button" class="hp-cat-chip" data-icon-cat="${esc(cat)}">${esc(cat)}</button>`)
                    .join('')}
                </div>`
              : ''
          }
          <div class="hp-icon-modal-grid" id="hpIconModalGrid"></div>
          <div class="hp-icon-modal-foot">
            <div class="hp-drawer-row">
              ${
                iconhubEnabled
                  ? `<button type="button" class="btn btn-ghost btn-sm" id="hpIconModalUpload">去 IconHub 上传 ↗</button>`
                  : ''
              }
              ${
                currentIcon
                  ? `<button type="button" class="btn btn-ghost btn-sm" id="hpIconModalClear">不使用图标（显示首字母）</button>`
                  : ''
              }
            </div>
            <button type="button" class="btn btn-tonal btn-sm" id="hpIconModalCancel">取消</button>
          </div>
        </div>
      `,
      onMount(modalBody) {
        const searchEl = modalBody.querySelector('#hpIconModalSearch');
        const countEl = modalBody.querySelector('#hpIconModalCount');
        const gridEl = modalBody.querySelector('#hpIconModalGrid');
        const catsEl = modalBody.querySelector('#hpIconModalCats');

        const drawGrid = () => {
          const kw = query.trim().toLowerCase();
          const filtered = iconList.filter((ic) => {
            if (activeCat !== 'all' && String(ic.category || '').trim() !== activeCat) return false;
            if (!kw) return true;
            return (
              String(ic.name || '').toLowerCase().includes(kw) ||
              String(ic.slug || '').toLowerCase().includes(kw) ||
              String(ic.category || '').toLowerCase().includes(kw)
            );
          });

          if (countEl) {
            countEl.textContent = kw || activeCat !== 'all'
              ? `${filtered.length} / ${iconList.length}`
              : `${iconList.length} 个`;
          }

          if (!filtered.length) {
            gridEl.innerHTML = `<div class="hp-icon-modal-empty">${
              iconhubEnabled
                ? '未找到匹配的图标，可尝试更换关键词或前往 IconHub 上传'
                : 'IconHub 图标库插件未启用，当前将使用文字首字母作为服务图标'
            }</div>`;
            return;
          }

          gridEl.innerHTML = filtered
            .map((ic) => {
              const iconSrc = safeUrl(ic.url, { allowRelative: true });
              if (!iconSrc) return '';
              const isSelected =
                Boolean(currentIcon) &&
                (currentIcon === ic.url || (ic.legacyUrl && currentIcon === ic.legacyUrl));
              return `
                <button type="button" class="hp-icon-tile ${isSelected ? 'is-selected' : ''}" data-pick-icon="${esc(iconSrc)}" title="${esc(ic.name)}${ic.category ? ` · ${esc(ic.category)}` : ''}">
                  <span class="hp-icon-tile-check" aria-hidden="true">${SVG_CHECK}</span>
                  <span class="hp-icon-tile-img">
                    <img src="${esc(iconSrc)}" alt="${esc(ic.name)}" data-fallback-text="${esc(ic.name || serviceName)}" loading="lazy" />
                  </span>
                  <span class="hp-icon-tile-name">${esc(ic.name)}</span>
                </button>
              `;
            })
            .join('');

          attachImgFallback(gridEl, 'img[data-fallback-text]', 'hp-tile-monogram');

          gridEl.querySelectorAll('[data-pick-icon]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const picked = btn.getAttribute('data-pick-icon') || '';
              if (typeof onSelect === 'function') onSelect(picked);
              closeModal(false);
            });
          });
        };

        searchEl?.addEventListener('input', () => {
          query = searchEl.value || '';
          drawGrid();
        });

        catsEl?.querySelectorAll('[data-icon-cat]').forEach((btn) => {
          btn.addEventListener('click', () => {
            activeCat = btn.getAttribute('data-icon-cat') || 'all';
            catsEl.querySelectorAll('[data-icon-cat]').forEach((b) => {
              b.classList.toggle('active', b === btn);
            });
            drawGrid();
          });
        });

        modalBody.querySelector('#hpIconModalClear')?.addEventListener('click', () => {
          if (typeof onSelect === 'function') onSelect('');
          closeModal(false);
        });
        modalBody.querySelector('#hpIconModalCancel')?.addEventListener('click', () => closeModal(false));
        modalBody.querySelector('#hpIconModalUpload')?.addEventListener('click', () => {
          closeModal(true);
          if (typeof onJumpIconHub === 'function') onJumpIconHub();
        });

        drawGrid();
        setTimeout(() => searchEl?.focus({ preventScroll: true }), 40);
      },
    });
  }

  function openServiceDrawer(serviceId = null, presetGroupId = null) {
    const openluckyEnabled = isPluginEnabled('openlucky');
    const iconhubEnabled = isPluginEnabled('iconhub');
    const gatewayEnabled = isPluginEnabled('gateway');
    const editing = serviceId ? portal.services.find((s) => s.id === serviceId) : null;
    const validPreset =
      presetGroupId && portal.groups.some((g) => g.id === presetGroupId) ? presetGroupId : null;
    const validActive =
      activeGroupId !== 'all' && portal.groups.some((g) => g.id === activeGroupId) ? activeGroupId : null;
    let selectedGroupId = editing?.groupId || validPreset || validActive || portal.groups[0]?.id || 'default';
    let selectedIcon = editing?.icon || '';

    const { list: proxyOptions, byDomain: proxyByDomain } = buildProxyDomainOptions(editing);
    const showProxyAddrOption = openluckyEnabled || proxyOptions.length > 0;
    const editingProxyDomain = editing ? normalizeDomainHost(editing.proxyDomain || '') : '';
    const editingHost = editing ? normalizeDomainHost(editing.href || '') : '';
    const matchedProxyOpt =
      (editingProxyDomain && proxyByDomain.get(editingProxyDomain)) ||
      (editingHost && proxyByDomain.get(editingHost)) ||
      null;

    let addrMode = !showProxyAddrOption
      ? 'direct'
      : editing
        ? matchedProxyOpt
          ? 'proxy'
          : 'direct'
        : proxyOptions.length
          ? 'proxy'
          : 'direct';
    let selectedProxyDomain = matchedProxyOpt ? matchedProxyOpt.domain : '';

    let proxyModeUseBackend = (() => {
      const gw = selectedProxyDomain ? gwByDomain.get(selectedProxyDomain) : null;
      if (editing) {
        if (editing.useBackendProxy === true) return true;
        if (gw) return Boolean(gw.enabled);
        if (editing.proxyDomain) return false;
        return true;
      }
      return gw ? Boolean(gw.enabled) : true;
    })();
    let directModeUseBackend = Boolean(editing?.useBackendProxy === true);
    const initialUseBackendProxy = addrMode === 'proxy' ? proxyModeUseBackend : directModeUseBackend;
    let autoFilledName = '';
    let autoFilledIcon = '';
    let userChangedGroup = false;
    const useGroupPills = portal.groups.length <= 12;

    openDrawer({
      title: editing ? `编辑服务 · ${editing.name}` : '新增 Homepage 服务入口',
      width: 540,
      contentHtml: `
        <form id="hpSvcForm" class="hp-drawer-stack hp-svc-form">
          <div class="field">
            <label for="hpSvcName">服务名称 *</label>
            <input class="input hp-input" id="hpSvcName" name="name" required maxlength="80" placeholder="例如：Emby、飞牛影视、GitLab" value="${esc(editing?.name || '')}" />
          </div>

          <div class="field">
            <label for="hpSvcDesc">简介说明（可选）</label>
            <input class="input hp-input" id="hpSvcDesc" name="description" maxlength="120" placeholder="留空将默认展示域名地址，例如：电影与剧集 · 在线播放" value="${esc(editing?.description || '')}" />
          </div>

          <div class="hp-form-section-card">
            <div class="hp-form-section-head">
              <span class="hp-form-section-label">访问地址 *</span>
            </div>

            ${
              showProxyAddrOption
                ? `
            <div class="hp-seg-control" role="tablist" aria-label="访问地址来源">
              <button type="button" class="hp-seg-btn ${addrMode === 'proxy' ? 'active' : ''}" data-addr-mode="proxy" role="tab" aria-selected="${addrMode === 'proxy' ? 'true' : 'false'}">选择我的反代域名</button>
              <button type="button" class="hp-seg-btn ${addrMode === 'direct' ? 'active' : ''}" data-addr-mode="direct" role="tab" aria-selected="${addrMode === 'direct' ? 'true' : 'false'}">手动填写直连地址</button>
            </div>

            <div class="hp-addr-panel" id="hpAddrProxyPanel" ${addrMode === 'proxy' ? '' : 'hidden'}>
              <button
                type="button"
                class="hp-domain-trigger"
                id="hpDomainTrigger"
                aria-haspopup="listbox"
                aria-expanded="false"
                ${proxyOptions.length ? '' : 'disabled'}
              ></button>
              <div class="hp-proxy-info-bar" id="hpProxyInfoBar" ${selectedProxyDomain ? '' : 'hidden'}>
                <div class="hp-proxy-info-main">
                  <span class="hp-proxy-state-dot is-on" id="hpProxyInfoDot" aria-hidden="true"></span>
                  <span class="hp-proxy-state-text" id="hpProxyInfoState"></span>
                  <span class="hp-proxy-upstream mono" id="hpProxyInfoUpstream"></span>
                </div>
                ${
                  openluckyEnabled
                    ? `<button type="button" class="hp-inline-link" id="hpProxyGoEditBtn">前往反代配置 ↗</button>`
                    : ''
                }
              </div>
            </div>`
                : ''
            }

            <div class="hp-addr-panel" id="hpAddrDirectPanel" ${addrMode === 'direct' ? '' : 'hidden'}>
              <input class="input mono hp-input" id="hpSvcHref" name="href" type="url" placeholder="https://192.168.31.12:4400/ui/" value="${esc(editing?.href || '')}" />
            </div>
          </div>

          <div class="field">
            <label${useGroupPills ? '' : ' for="hpSvcGroup"'}>所属分组</label>
            ${
              useGroupPills
                ? `<div class="hp-group-chip-list" id="hpSvcGroupChips" role="radiogroup" aria-label="所属分组">
                    ${portal.groups
                      .map(
                        (g) => `
                          <button
                            type="button"
                            class="hp-group-chip ${g.id === selectedGroupId ? 'active' : ''}"
                            data-svc-group-id="${esc(g.id)}"
                            role="radio"
                            aria-checked="${g.id === selectedGroupId ? 'true' : 'false'}"
                          >${esc(g.name)}</button>
                        `
                      )
                      .join('')}
                  </div>`
                : `<select class="hp-select" id="hpSvcGroup" name="groupId">
                    ${portal.groups
                      .map(
                        (g) =>
                          `<option value="${esc(g.id)}" ${g.id === selectedGroupId ? 'selected' : ''}>${esc(g.name)}</option>`
                      )
                      .join('')}
                  </select>`
            }
          </div>

          <div class="hp-settings-group">
            <label class="hp-setting-row" id="hpBackendProxyRow" for="hpUseBackendProxy" ${
              (addrMode === 'proxy' && !gatewayEnabled) || (addrMode === 'direct' && !openluckyEnabled) ? 'hidden' : ''
            }>
              <div class="hp-setting-meta">
                <span class="hp-setting-title">后端代理</span>
                <span class="hp-setting-desc" id="hpProxyToggleDesc"></span>
              </div>
              <span class="ios-switch">
                <input type="checkbox" id="hpUseBackendProxy" ${initialUseBackendProxy ? 'checked' : ''} />
                <span class="ios-switch-track"><span class="ios-switch-thumb"></span></span>
              </span>
            </label>

            ${
              openluckyEnabled
                ? `<div class="hp-setting-subpanel" id="hpDirectProxySubpanel" hidden>
              <span>保存后可一键预填此直连地址到 OpenLucky 创建 HTTPS 反代</span>
              <button type="button" class="btn btn-tonal btn-sm" id="hpSaveAndGenProxyBtn">保存并前往生成反代 ↗</button>
            </div>`
                : ''
            }

            <label class="hp-setting-row" for="hpSvcPinned">
              <div class="hp-setting-meta">
                <span class="hp-setting-title">固定到首页</span>
                <span class="hp-setting-desc">在首页「常用服务」卡片中快速展示</span>
              </div>
              <span class="ios-switch">
                <input type="checkbox" id="hpSvcPinned" ${editing ? (editing.pinned ? 'checked' : '') : 'checked'} />
                <span class="ios-switch-track"><span class="ios-switch-thumb"></span></span>
              </span>
            </label>
          </div>

          <div class="field">
            <label>服务图标</label>
            <div class="hp-icon-picker-card" id="hpFormIconCard">
              <button type="button" class="hp-icon-card-preview" id="hpFormIconPreviewBtn" title="${iconhubEnabled ? '点击选择或更换图标' : '服务图标预览'}" ${iconhubEnabled ? '' : 'disabled'}></button>
              <div class="hp-icon-card-meta">
                <div class="hp-icon-card-title" id="hpFormIconTitle"></div>
                <div class="hp-icon-card-sub" id="hpFormIconSub"></div>
              </div>
              <div class="hp-icon-card-actions">
                ${
                  iconhubEnabled
                    ? `<button type="button" class="btn btn-tonal btn-sm" id="hpFormIconPickBtn">选择图标</button>`
                    : ''
                }
                <button type="button" class="btn btn-ghost btn-sm" id="hpFormIconClear" hidden>清除</button>
              </div>
            </div>
          </div>

          <div class="hp-drawer-foot">
            ${
              editing
                ? `<button type="button" class="btn btn-danger-tonal btn-sm" id="hpSvcDeleteBtn">删除此服务</button>`
                : `<span></span>`
            }
            <div class="hp-drawer-row">
              <button type="button" class="btn btn-tonal" id="hpSvcCancelBtn">取消</button>
              <button type="submit" class="btn btn-primary">${editing ? '保存修改' : '添加服务'}</button>
            </div>
          </div>
        </form>
      `,
      onMount(bodyEl) {
        const nameInput = bodyEl.querySelector('#hpSvcName');
        const descInput = bodyEl.querySelector('#hpSvcDesc');
        const hrefInput = bodyEl.querySelector('#hpSvcHref');
        const groupSel = bodyEl.querySelector('#hpSvcGroup');
        const groupChipsEl = bodyEl.querySelector('#hpSvcGroupChips');
        const pinnedChk = bodyEl.querySelector('#hpSvcPinned');
        const useProxyChk = bodyEl.querySelector('#hpUseBackendProxy');
        const domainTriggerBtn = bodyEl.querySelector('#hpDomainTrigger');
        const proxyPanelEl = bodyEl.querySelector('#hpAddrProxyPanel');
        const directPanelEl = bodyEl.querySelector('#hpAddrDirectPanel');
        const proxyInfoBar = bodyEl.querySelector('#hpProxyInfoBar');
        const proxyInfoDot = bodyEl.querySelector('#hpProxyInfoDot');
        const proxyInfoState = bodyEl.querySelector('#hpProxyInfoState');
        const proxyInfoUpstream = bodyEl.querySelector('#hpProxyInfoUpstream');
        const proxyGoEditBtn = bodyEl.querySelector('#hpProxyGoEditBtn');
        const backendProxyRow = bodyEl.querySelector('#hpBackendProxyRow');
        const proxyToggleDesc = bodyEl.querySelector('#hpProxyToggleDesc');
        const directSubpanel = bodyEl.querySelector('#hpDirectProxySubpanel');
        const iconPreviewBtn = bodyEl.querySelector('#hpFormIconPreviewBtn');
        const iconTitleEl = bodyEl.querySelector('#hpFormIconTitle');
        const iconSubEl = bodyEl.querySelector('#hpFormIconSub');
        const iconPickBtn = bodyEl.querySelector('#hpFormIconPickBtn');
        const iconClearBtn = bodyEl.querySelector('#hpFormIconClear');

        /* --- Floating Searchable Domain Popover state & lifecycle --- */
        let domainPopoverEl = null;
        let domainPopSearch = '';
        let domainOnlyUnadded = false;
        let domainFocusIdx = 0;

        const closeDomainPopover = ({ restoreFocus = false } = {}) => {
          if (!domainPopoverEl) return;
          domainPopoverEl.remove();
          domainPopoverEl = null;
          domainTriggerBtn?.setAttribute('aria-expanded', 'false');
          document.removeEventListener('mousedown', onDocMouseDown, true);
          document.removeEventListener('keydown', onDocKeyDown, true);
          window.removeEventListener('resize', positionDomainPopover);
          window.removeEventListener('scroll', positionDomainPopover, true);
          if (restoreFocus && domainTriggerBtn?.isConnected) {
            domainTriggerBtn.focus();
          }
        };

        const positionDomainPopover = () => {
          if (!domainPopoverEl || !domainTriggerBtn) return;
          if (!domainTriggerBtn.isConnected) {
            closeDomainPopover();
            return;
          }
          const r = domainTriggerBtn.getBoundingClientRect();
          const width = Math.min(window.innerWidth - 20, Math.max(r.width, 340));
          const left = Math.max(10, Math.min(r.left, window.innerWidth - width - 10));
          const spaceBelow = window.innerHeight - r.bottom - 12;
          const spaceAbove = r.top - 12;
          const openUp = spaceBelow < 230 && spaceAbove > spaceBelow;
          const maxH = Math.max(190, Math.min(360, openUp ? spaceAbove : spaceBelow));
          domainPopoverEl.style.width = `${width}px`;
          domainPopoverEl.style.left = `${left}px`;
          domainPopoverEl.style.maxHeight = `${maxH}px`;
          const actualH = Math.min(domainPopoverEl.scrollHeight || maxH, maxH);
          domainPopoverEl.style.top = `${openUp ? Math.max(10, r.top - actualH - 6) : r.bottom + 6}px`;
        };

        const onDocMouseDown = (e) => {
          if (
            domainPopoverEl &&
            !domainPopoverEl.contains(e.target) &&
            !domainTriggerBtn?.contains(e.target)
          ) {
            closeDomainPopover();
          }
        };

        const onDocKeyDown = (e) => {
          if (!domainPopoverEl) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            closeDomainPopover({ restoreFocus: true });
          }
        };

        const setGroupValue = (gid, { fromUser = false } = {}) => {
          if (!gid) return;
          selectedGroupId = gid;
          if (fromUser) userChangedGroup = true;
          if (groupSel) {
            groupSel.value = gid;
            groupSel.dispatchEvent(new Event('change', { bubbles: false }));
          }
          if (groupChipsEl) {
            groupChipsEl.querySelectorAll('[data-svc-group-id]').forEach((b) => {
              const isAct = b.getAttribute('data-svc-group-id') === gid;
              b.classList.toggle('active', isAct);
              b.setAttribute('aria-checked', isAct ? 'true' : 'false');
            });
          }
        };

        const refreshIconCard = () => {
          const safe = safeUrl(selectedIcon, { allowRelative: true });
          const displayName = nameInput?.value.trim() || editing?.name || '服务';
          const matched = findIconRecord(selectedIcon);

          if (iconPreviewBtn) {
            if (safe) {
              iconPreviewBtn.innerHTML = `<img src="${esc(safe)}" alt="${esc(matched?.name || displayName)}" data-fallback-text="${esc(displayName)}" />`;
              attachImgFallback(iconPreviewBtn, 'img[data-fallback-text]', 'hp-tile-monogram');
            } else {
              iconPreviewBtn.innerHTML = `<span class="hp-tile-monogram" aria-hidden="true">${esc(monogramFor(displayName))}</span>`;
            }
          }
          if (iconTitleEl) {
            iconTitleEl.textContent = safe ? matched?.name || '自定义图标' : '未选择图标';
          }
          if (iconSubEl) {
            iconSubEl.textContent = safe
              ? matched?.category
                ? `IconHub · ${matched.category}`
                : iconhubEnabled
                  ? '来自 IconHub 图标库'
                  : '已配置图标（内置或自定义路径）'
              : iconhubEnabled
                ? `未设置时将显示首字母 · 图标库共 ${iconList.length} 个`
                : '未设置时将显示文字首字母（IconHub 未启用）';
          }
          if (iconPickBtn) {
            iconPickBtn.textContent = safe ? '更换图标' : '选择图标';
          }
          if (iconClearBtn) {
            iconClearBtn.hidden = !safe;
          }
        };

        const renderDomainTrigger = () => {
          if (!domainTriggerBtn) return;
          if (!proxyOptions.length) {
            domainTriggerBtn.classList.remove('has-value');
            domainTriggerBtn.innerHTML = `
              <span class="hp-domain-trigger-empty">
                <span class="hp-domain-trigger-icon">${SVG_GLOBE}</span>
                <span class="hp-domain-trigger-placeholder">暂无可用反代域名，请切换到手动填写</span>
              </span>
            `;
            return;
          }
          const opt = selectedProxyDomain ? proxyByDomain.get(selectedProxyDomain) || null : null;
          if (!opt) {
            domainTriggerBtn.classList.remove('has-value');
            domainTriggerBtn.innerHTML = `
              <span class="hp-domain-trigger-empty">
                <span class="hp-domain-trigger-icon">${SVG_GLOBE}</span>
                <span class="hp-domain-trigger-placeholder">搜索或选择我的反代域名…</span>
              </span>
              <span class="hp-domain-trigger-right">
                <span class="hp-domain-count-pill mono">${proxyOptions.length} 个</span>
                <span class="hp-domain-chevron">${SVG_CHEVRON_DOWN}</span>
              </span>
            `;
            return;
          }
          const showTitle = opt.title && opt.title.toLowerCase() !== opt.domain.toLowerCase();
          domainTriggerBtn.classList.add('has-value');
          domainTriggerBtn.innerHTML = `
            <span class="hp-domain-trigger-content">
              <span class="hp-domain-trigger-top">
                <span class="hp-proxy-state-dot ${opt.enabled ? 'is-on' : 'is-off'}" aria-hidden="true"></span>
                <span class="hp-domain-trigger-host mono">${esc(opt.domain)}</span>
                ${showTitle ? `<span class="hp-domain-trigger-title">${esc(opt.title)}</span>` : ''}
              </span>
              <span class="hp-domain-trigger-sub mono">${esc(opt.upstreamUrl || '由反代规则托管')}</span>
            </span>
            <span class="hp-domain-trigger-right">
              <span class="hp-domain-switch-label">切换</span>
              <span class="hp-domain-chevron">${SVG_CHEVRON_DOWN}</span>
            </span>
          `;
        };

        const syncProxyInfoAndToggleUI = () => {
          const isProxy = addrMode === 'proxy';
          if (proxyPanelEl) proxyPanelEl.hidden = !isProxy;
          if (directPanelEl) directPanelEl.hidden = isProxy;
          if (!isProxy) closeDomainPopover();

          bodyEl.querySelectorAll('[data-addr-mode]').forEach((btn) => {
            const active = btn.getAttribute('data-addr-mode') === addrMode;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
          });

          renderDomainTrigger();

          const opt = selectedProxyDomain ? proxyByDomain.get(selectedProxyDomain) || null : null;
          if (proxyInfoBar) {
            proxyInfoBar.hidden = !isProxy || !opt;
          }
          if (isProxy && opt) {
            if (proxyInfoDot) {
              proxyInfoDot.className = `hp-proxy-state-dot ${opt.enabled ? 'is-on' : 'is-off'}`;
            }
            if (proxyInfoState) {
              proxyInfoState.textContent = opt.enabled ? '规则已启用' : '规则已停用';
            }
            if (proxyInfoUpstream) {
              const upText = opt.groupName ? `· 分组：${opt.groupName}` : opt.hasGwRoute ? '· 已接入网关代理' : '· OpenLucky 反代';
              proxyInfoUpstream.textContent = upText;
              proxyInfoUpstream.title = opt.upstreamUrl || opt.domain;
            }
          }

          if (backendProxyRow) {
            backendProxyRow.hidden = (isProxy && !gatewayEnabled) || (!isProxy && !openluckyEnabled);
          }

          if (proxyToggleDesc) {
            if (isProxy) {
              proxyToggleDesc.textContent = opt
                ? `同步 ${opt.domain} 的网关代理路由启用状态与元信息`
                : '选择反代域名后，自动同步关联后端代理路由状态';
            } else {
              proxyToggleDesc.textContent = openluckyEnabled
                ? '开启后可将此直连地址配置为 OpenLucky 反代规则'
                : '记录此服务使用后端代理状态';
            }
          }

          if (directSubpanel) {
            directSubpanel.hidden = !openluckyEnabled || isProxy || !useProxyChk?.checked;
          }
        };

        const applySelectedDomain = (dom) => {
          selectedProxyDomain = dom || '';
          if (selectedProxyDomain) {
            const opt = proxyByDomain.get(selectedProxyDomain);
            const gw = gwByDomain.get(selectedProxyDomain);
            if (hrefInput) {
              hrefInput.value = `https://${selectedProxyDomain}/`;
            }
            proxyModeUseBackend = gw ? Boolean(gw.enabled) : true;
            if (useProxyChk) {
              useProxyChk.checked = proxyModeUseBackend;
            }
            if (!editing && opt) {
              const curName = nameInput?.value.trim() || '';
              if (nameInput && (!curName || curName === autoFilledName)) {
                nameInput.value = opt.title || selectedProxyDomain;
                autoFilledName = nameInput.value;
              }
              if (!userChangedGroup && opt.groupName) {
                const matchedGrp = portal.groups.find((g) => g.name === opt.groupName);
                if (matchedGrp) setGroupValue(matchedGrp.id, { fromUser: false });
              }
              if (!selectedIcon || selectedIcon === autoFilledIcon) {
                const matchedIcon =
                  safeUrl(opt.icon || '', { allowRelative: true }) ||
                  safeUrl(
                    findBestIconMatch(iconList, { name: opt.title, domain: selectedProxyDomain })?.url || '',
                    { allowRelative: true }
                  );
                if (matchedIcon) {
                  selectedIcon = matchedIcon;
                  autoFilledIcon = matchedIcon;
                }
              }
              refreshIconCard();
            }
          }
          syncProxyInfoAndToggleUI();
        };

        const openDomainPopover = () => {
          if (!proxyOptions.length) return;
          if (domainPopoverEl) {
            closeDomainPopover({ restoreFocus: true });
            return;
          }
          domainPopSearch = '';
          domainOnlyUnadded = false;
          domainFocusIdx = 0;

          const hasUnadded = proxyOptions.some((o) => !o.alreadyInPortal);
          const hasAdded = proxyOptions.some((o) => o.alreadyInPortal);
          const showUnaddedToggle = hasUnadded && hasAdded;

          const pop = document.createElement('div');
          pop.className = 'hp-domain-popover';
          pop.setAttribute('role', 'listbox');
          pop.setAttribute('aria-label', '选择反代域名');
          pop.innerHTML = `
            <div class="hp-domain-pop-head">
              <div class="hp-domain-pop-search">
                ${SVG_SEARCH}
                <input type="text" id="hpDomainPopSearchInput" placeholder="搜索域名、服务名或上游 IP…" autocomplete="off" />
              </div>
              ${
                showUnaddedToggle
                  ? `<button type="button" class="hp-domain-filter-pill" id="hpDomainUnaddedBtn" aria-pressed="false">仅未收录</button>`
                  : ''
              }
            </div>
            <div class="hp-domain-pop-list" id="hpDomainPopList"></div>
          `;
          document.body.appendChild(pop);
          domainPopoverEl = pop;
          domainTriggerBtn?.setAttribute('aria-expanded', 'true');

          const searchInput = pop.querySelector('#hpDomainPopSearchInput');
          const unaddedBtn = pop.querySelector('#hpDomainUnaddedBtn');
          const listEl = pop.querySelector('#hpDomainPopList');

          let visibleOpts = [];

          const renderPopList = () => {
            const kw = domainPopSearch.trim().toLowerCase();
            visibleOpts = proxyOptions.filter((opt) => {
              if (domainOnlyUnadded && opt.alreadyInPortal && opt.domain !== selectedProxyDomain) return false;
              if (!kw) return true;
              return (
                opt.domain.toLowerCase().includes(kw) ||
                String(opt.title || '').toLowerCase().includes(kw) ||
                String(opt.upstreamUrl || '').toLowerCase().includes(kw) ||
                String(opt.groupName || '').toLowerCase().includes(kw)
              );
            });

            if (domainFocusIdx >= visibleOpts.length) domainFocusIdx = Math.max(0, visibleOpts.length - 1);

            if (!visibleOpts.length) {
              listEl.innerHTML = `<div class="hp-domain-pop-empty">没有匹配的反代域名</div>`;
              positionDomainPopover();
              return;
            }

            listEl.innerHTML = visibleOpts
              .map((opt, idx) => {
                const isSelected = opt.domain === selectedProxyDomain;
                const isFocused = idx === domainFocusIdx;
                const showTitle = opt.title && opt.title.toLowerCase() !== opt.domain.toLowerCase();
                return `
                  <button
                    type="button"
                    class="hp-domain-opt ${isSelected ? 'is-selected' : ''} ${isFocused ? 'is-focused' : ''}"
                    data-domain-opt="${esc(opt.domain)}"
                    data-domain-idx="${idx}"
                    role="option"
                    aria-selected="${isSelected ? 'true' : 'false'}"
                  >
                    <span class="hp-domain-opt-main">
                      <span class="hp-domain-opt-top">
                        <span class="hp-proxy-state-dot ${opt.enabled ? 'is-on' : 'is-off'}" aria-hidden="true"></span>
                        <span class="hp-domain-opt-host mono">${esc(opt.domain)}</span>
                        ${showTitle ? `<span class="hp-domain-opt-title">${esc(opt.title)}</span>` : ''}
                        ${opt.alreadyInPortal ? `<span class="hp-domain-opt-tag">已收录</span>` : ''}
                      </span>
                      <span class="hp-domain-opt-sub">
                        <span class="mono">${esc(opt.upstreamUrl || '反代托管')}</span>
                        ${opt.groupName ? `<span class="hp-domain-opt-grp">${esc(opt.groupName)}</span>` : ''}
                      </span>
                    </span>
                    <span class="hp-domain-opt-check" aria-hidden="true">${SVG_CHECK}</span>
                  </button>
                `;
              })
              .join('');

            listEl.querySelectorAll('[data-domain-opt]').forEach((btn) => {
              btn.addEventListener('click', () => {
                const dom = btn.getAttribute('data-domain-opt') || '';
                applySelectedDomain(dom);
                closeDomainPopover({ restoreFocus: true });
              });
              btn.addEventListener('mouseenter', () => {
                const idx = Number(btn.getAttribute('data-domain-idx'));
                if (Number.isInteger(idx)) {
                  domainFocusIdx = idx;
                  listEl.querySelectorAll('.hp-domain-opt').forEach((el, i) => {
                    el.classList.toggle('is-focused', i === domainFocusIdx);
                  });
                }
              });
            });

            positionDomainPopover();
          };

          searchInput?.addEventListener('input', () => {
            domainPopSearch = searchInput.value || '';
            domainFocusIdx = 0;
            renderPopList();
          });

          searchInput?.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              if (!visibleOpts.length) return;
              domainFocusIdx = (domainFocusIdx + 1) % visibleOpts.length;
              renderPopList();
              listEl.querySelector(`.hp-domain-opt[data-domain-idx="${domainFocusIdx}"]`)?.scrollIntoView({ block: 'nearest' });
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              if (!visibleOpts.length) return;
              domainFocusIdx = (domainFocusIdx - 1 + visibleOpts.length) % visibleOpts.length;
              renderPopList();
              listEl.querySelector(`.hp-domain-opt[data-domain-idx="${domainFocusIdx}"]`)?.scrollIntoView({ block: 'nearest' });
            } else if (e.key === 'Enter') {
              if (visibleOpts[domainFocusIdx]) {
                e.preventDefault();
                applySelectedDomain(visibleOpts[domainFocusIdx].domain);
                closeDomainPopover({ restoreFocus: true });
              }
            }
          });

          unaddedBtn?.addEventListener('click', () => {
            domainOnlyUnadded = !domainOnlyUnadded;
            unaddedBtn.classList.toggle('active', domainOnlyUnadded);
            unaddedBtn.setAttribute('aria-pressed', domainOnlyUnadded ? 'true' : 'false');
            domainFocusIdx = 0;
            renderPopList();
          });

          renderPopList();
          document.addEventListener('mousedown', onDocMouseDown, true);
          document.addEventListener('keydown', onDocKeyDown, true);
          window.addEventListener('resize', positionDomainPopover);
          window.addEventListener('scroll', positionDomainPopover, true);
          setTimeout(() => searchInput?.focus({ preventScroll: true }), 20);
        };

        domainTriggerBtn?.addEventListener('click', openDomainPopover);

        bodyEl.querySelectorAll('[data-addr-mode]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const nextMode = btn.getAttribute('data-addr-mode');
            if (!nextMode || nextMode === addrMode) return;
            addrMode = nextMode;
            if (useProxyChk) {
              useProxyChk.checked = addrMode === 'proxy' ? proxyModeUseBackend : directModeUseBackend;
            }
            syncProxyInfoAndToggleUI();
            if (addrMode === 'direct') {
              hrefInput?.focus();
            }
          });
        });

        groupChipsEl?.querySelectorAll('[data-svc-group-id]').forEach((btn) => {
          btn.addEventListener('click', () => {
            setGroupValue(btn.getAttribute('data-svc-group-id') || '', { fromUser: true });
          });
        });

        groupSel?.addEventListener('change', () => {
          selectedGroupId = groupSel.value || selectedGroupId;
          userChangedGroup = true;
        });

        nameInput?.addEventListener('input', () => {
          if (!selectedIcon) refreshIconCard();
        });

        useProxyChk?.addEventListener('change', () => {
          if (addrMode === 'proxy') {
            proxyModeUseBackend = Boolean(useProxyChk.checked);
          } else {
            directModeUseBackend = Boolean(useProxyChk.checked);
          }
          syncProxyInfoAndToggleUI();
        });

        proxyGoEditBtn?.addEventListener('click', () => {
          if (!selectedProxyDomain) return;
          closeDomainPopover();
          closeDrawer(false);
          jumpToOpenLuckyEdit(selectedProxyDomain);
        });

        const triggerOpenIconModal = () => {
          if (!iconhubEnabled) return;
          closeDomainPopover();
          openServiceIconModal({
            currentIcon: selectedIcon,
            serviceName: nameInput?.value.trim() || editing?.name || '',
            onSelect(nextIconUrl) {
              selectedIcon = nextIconUrl || '';
              autoFilledIcon = '';
              refreshIconCard();
            },
            onJumpIconHub() {
              closeDrawer(false);
              ctx.navigate('iconhub');
            },
          });
        };

        iconPickBtn?.addEventListener('click', triggerOpenIconModal);
        iconPreviewBtn?.addEventListener('click', triggerOpenIconModal);
        iconClearBtn?.addEventListener('click', () => {
          selectedIcon = '';
          autoFilledIcon = '';
          refreshIconCard();
        });

        bodyEl.querySelector('#hpSvcCancelBtn')?.addEventListener('click', () => {
          closeDomainPopover();
          closeDrawer(false);
        });

        bodyEl.querySelector('#hpSvcDeleteBtn')?.addEventListener('click', async () => {
          closeDomainPopover();
          const ok = await deleteService(editing.id);
          if (ok) closeDrawer(false);
        });

        const submitService = async ({ jumpToCreateProxy = false } = {}) => {
          closeDomainPopover();
          const name = nameInput?.value.trim() || '';
          const groupId = selectedGroupId || groupSel?.value || portal.groups[0]?.id || 'default';
          const description = descInput?.value.trim() || '';
          const pinned = Boolean(pinnedChk?.checked);
          const useBackendProxy = jumpToCreateProxy ? true : Boolean(useProxyChk?.checked);

          if (!name) {
            toast('请填写服务名称', 'warn');
            nameInput?.focus();
            return;
          }

          let href = '';
          let proxyDomain = '';
          if (addrMode === 'proxy') {
            if (!selectedProxyDomain) {
              toast('请选择一个反代域名，或切换到手动填写直连地址', 'warn');
              openDomainPopover();
              return;
            }
            proxyDomain = selectedProxyDomain;
            if (editing && normalizeDomainHost(editing.href) === selectedProxyDomain) {
              href = safeUrl(editing.href) || `https://${selectedProxyDomain}/`;
            } else {
              href = `https://${selectedProxyDomain}/`;
            }
          } else {
            const rawHref = hrefInput?.value.trim() || '';
            href = safeUrl(rawHref);
            if (!href) {
              toast('请输入合法的 http:// 或 https:// 地址', 'warn');
              hrefInput?.focus();
              return;
            }
          }

          const item = {
            id: editing ? editing.id : genId('svc'),
            name,
            href,
            groupId,
            icon: safeUrl(selectedIcon, { allowRelative: true }),
            pinned,
            ...(description ? { description } : {}),
            ...(useBackendProxy ? { useBackendProxy: true } : {}),
            ...(proxyDomain ? { proxyDomain } : {}),
          };

          const nextServices = editing
            ? portal.services.map((s) => (s.id === editing.id ? item : s))
            : [...portal.services, item];

          const ok = await persistPortal(
            { ...portal, services: nextServices },
            editing ? `已保存「${name}」修改` : `已添加「${name}」`,
            { refreshStatus: true }
          );

          if (!ok) return;

          if (gatewayEnabled && addrMode === 'proxy' && proxyDomain) {
            const existingGw = gwByDomain.get(proxyDomain) || null;
            const opt = proxyByDomain.get(proxyDomain) || null;
            if (existingGw || useBackendProxy) {
              try {
                const gwRes = await syncGatewayRouteFields(
                  proxyDomain,
                  {
                    serviceName: name,
                    icon: item.icon || '',
                    enabled: useBackendProxy,
                    ...(existingGw
                      ? { onlyIfExists: true }
                      : opt?.upstreamUrl
                        ? { upstreamUrl: opt.upstreamUrl }
                        : {}),
                  },
                  existingGw
                );
                if (gwRes?.route) gwByDomain.set(proxyDomain, gwRes.route);
              } catch {
                // non-blocking proxy metadata sync
              }
            }
          }

          closeDrawer(false);
          if (jumpToCreateProxy && openluckyEnabled) {
            jumpToOpenLuckyCreateFromService(item);
          }
        };

        bodyEl.querySelector('#hpSaveAndGenProxyBtn')?.addEventListener('click', () => {
          submitService({ jumpToCreateProxy: true });
        });

        bodyEl.querySelector('#hpSvcForm')?.addEventListener('submit', (e) => {
          e.preventDefault();
          submitService({ jumpToCreateProxy: false });
        });

        syncProxyInfoAndToggleUI();
        refreshIconCard();
        nameInput?.focus();
      },
    });
  }

  /* --------------------------------------------------------------------------
   * Drawer 3: Group Manager Drawer (create / rename / reorder / delete)
   * -------------------------------------------------------------------------- */
  function openGroupManagerDrawer(focusGroupId = null) {
    let editingGroupId = focusGroupId || null;

    openDrawer({
      title: '管理服务分组',
      width: 480,
      contentHtml: `
        <div class="hp-drawer-stack">
          <form id="hpMgrNewGroupForm" class="hp-drawer-row">
            <input class="input" id="hpMgrNewGroupName" type="text" maxlength="40" placeholder="输入新分组名称，例如：影音娱乐、开发工具…" style="flex:1;" />
            <button type="submit" class="btn btn-primary btn-sm">+ 新建分组</button>
          </form>
          <div class="hp-grp-mgr-list" id="hpMgrGroupList"></div>
          <div class="hp-drawer-foot">
            <span class="muted" style="font-size:11.5px;">共 <strong id="hpMgrGroupCount">${portal.groups.length}</strong> / 30 个分组</span>
            <button type="button" class="btn btn-tonal btn-sm" id="hpMgrCloseBtn">完成</button>
          </div>
        </div>
      `,
      onMount(bodyEl) {
        const listEl = bodyEl.querySelector('#hpMgrGroupList');
        const countEl = bodyEl.querySelector('#hpMgrGroupCount');
        const newForm = bodyEl.querySelector('#hpMgrNewGroupForm');
        const newInput = bodyEl.querySelector('#hpMgrNewGroupName');

        const drawGroupList = () => {
          if (countEl) countEl.textContent = String(portal.groups.length);
          listEl.innerHTML = portal.groups
            .map((g, idx) => {
              const cnt = portal.services.filter((s) => s.groupId === g.id).length;
              const isEditing = editingGroupId === g.id;
              const isFirst = idx === 0;
              const isLast = idx === portal.groups.length - 1;
              const canDelete = portal.groups.length > 1;

              if (isEditing) {
                return `
                  <form class="hp-grp-mgr-item is-focused" data-rename-form="${esc(g.id)}">
                    <input class="input hp-grp-mgr-input" type="text" maxlength="40" value="${esc(g.name)}" data-rename-input="${esc(g.id)}" required />
                    <button type="submit" class="btn btn-primary btn-sm">保存</button>
                    <button type="button" class="btn btn-ghost btn-sm" data-cancel-rename>取消</button>
                  </form>
                `;
              }

              return `
                <div class="hp-grp-mgr-item" data-mgr-group-id="${esc(g.id)}">
                  <span class="hp-section-accent" style="height:14px;" aria-hidden="true"></span>
                  <span class="hp-grp-mgr-name" title="${esc(g.name)}">${esc(g.name)}</span>
                  <span class="hp-section-count">${cnt}</span>
                  <button type="button" class="hp-sec-btn is-icon" data-mgr-up="${esc(g.id)}" ${isFirst ? 'disabled' : ''} title="上移" aria-label="上移分组">↑</button>
                  <button type="button" class="hp-sec-btn is-icon" data-mgr-down="${esc(g.id)}" ${isLast ? 'disabled' : ''} title="下移" aria-label="下移分组">↓</button>
                  <button type="button" class="hp-sec-btn" data-mgr-edit="${esc(g.id)}">重命名</button>
                  <button type="button" class="hp-sec-btn is-danger" data-mgr-del="${esc(g.id)}" ${canDelete ? '' : 'disabled'}>删除</button>
                </div>
              `;
            })
            .join('');

          listEl.querySelectorAll('[data-mgr-up]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const ok = await moveGroup(btn.getAttribute('data-mgr-up'), -1);
              if (ok) drawGroupList();
            });
          });

          listEl.querySelectorAll('[data-mgr-down]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const ok = await moveGroup(btn.getAttribute('data-mgr-down'), 1);
              if (ok) drawGroupList();
            });
          });

          listEl.querySelectorAll('[data-mgr-edit]').forEach((btn) => {
            btn.addEventListener('click', () => {
              editingGroupId = btn.getAttribute('data-mgr-edit');
              drawGroupList();
              const inp = listEl.querySelector(`[data-rename-input="${CSS.escape(editingGroupId)}"]`);
              inp?.focus();
              inp?.select();
            });
          });

          listEl.querySelectorAll('[data-cancel-rename]').forEach((btn) => {
            btn.addEventListener('click', () => {
              editingGroupId = null;
              drawGroupList();
            });
          });

          listEl.querySelectorAll('[data-rename-form]').forEach((form) => {
            form.addEventListener('submit', async (e) => {
              e.preventDefault();
              const gid = form.getAttribute('data-rename-form');
              const inp = form.querySelector('input');
              const ok = await renameGroup(gid, inp?.value || '');
              if (ok) {
                editingGroupId = null;
                drawGroupList();
              }
            });
          });

          listEl.querySelectorAll('[data-mgr-del]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const ok = await deleteGroup(btn.getAttribute('data-mgr-del'));
              if (ok) {
                editingGroupId = null;
                drawGroupList();
              }
            });
          });
        };

        newForm?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const ok = await createGroup(newInput?.value || '');
          if (ok) {
            if (newInput) newInput.value = '';
            drawGroupList();
          }
        });

        bodyEl.querySelector('#hpMgrCloseBtn')?.addEventListener('click', () => closeDrawer(false));

        drawGroupList();
        if (editingGroupId) {
          const inp = listEl.querySelector(`[data-rename-input="${CSS.escape(editingGroupId)}"]`);
          inp?.focus();
          inp?.select();
        }
      },
    });
  }

  /* --------------------------------------------------------------------------
   * Drawer 4: OpenLucky Import Drawer (GET /api/openlucky/overview)
   * -------------------------------------------------------------------------- */
  async function openOpenLuckyImportDrawer() {
    if (!isPluginEnabled('openlucky')) return;
    openDrawer({
      title: '从 OpenLucky 反代规则导入',
      width: 580,
      contentHtml: `<div class="muted" style="padding:24px;text-align:center;">正在读取 OpenLucky 反代规则…</div>`,
      async onMount(bodyEl) {
        try {
          const ov = await apiGet('/api/openlucky/overview');
          if (destroyed) return;

          const existingHosts = new Set(
            portal.services.map((s) => hostFromHref(s.href).toLowerCase())
          );
          const existingUrls = new Set(portal.services.map((s) => normalizeUrlKey(s.href)));

          const rawPairs = Array.isArray(ov?.pairedDomains) ? ov.pairedDomains : [];
          const seenDomains = new Set();
          const candidates = [];

          for (const p of rawPairs) {
            const domain = String(p?.domain || '').trim();
            if (!domain || domain.includes('*')) continue;
            const lowerDomain = domain.toLowerCase();
            if (seenDomains.has(lowerDomain) || existingHosts.has(lowerDomain)) continue;
            const href = safeUrl(`https://${domain}/`);
            if (!href || existingUrls.has(normalizeUrlKey(href))) continue;
            seenDomains.add(lowerDomain);

            const name = String(p.defaultRule?.name || p.homeRule?.name || domain).trim().slice(0, 80);
            const matchedIcon = iconList.find((ic) => {
              const ln = name.toLowerCase();
              const ld = lowerDomain;
              const icName = String(ic.name || '').toLowerCase();
              const icSlug = String(ic.slug || '').toLowerCase();
              return (
                (icName && (ln.includes(icName) || ld.includes(icName))) ||
                (icSlug && (ln.includes(icSlug) || ld.includes(icSlug)))
              );
            });

            candidates.push({
              domain,
              name,
              groupName: String(p.groupName || '常用服务').trim().slice(0, 40) || '常用服务',
              href,
              icon: safeUrl(matchedIcon?.url || '', { allowRelative: true }),
            });
          }

          if (!candidates.length) {
            bodyEl.innerHTML = `
              <div class="empty-state" style="padding:30px 14px;">
                <div class="empty-state-title">没有可新增导入的反代域名</div>
                <div class="empty-state-desc">OpenLucky 中的非泛域名服务均已存在于当前 Homepage 列表中</div>
              </div>
              <div class="hp-drawer-foot" style="justify-content:flex-end;">
                <button type="button" class="btn btn-tonal btn-sm" id="hpImportEmptyClose">关闭</button>
              </div>
            `;
            bodyEl.querySelector('#hpImportEmptyClose')?.addEventListener('click', () => closeDrawer(false));
            return;
          }

          const defaultTargetGroup =
            activeGroupId !== 'all' && portal.groups.some((g) => g.id === activeGroupId)
              ? activeGroupId
              : '__auto__';

          bodyEl.innerHTML = `
            <div class="hp-drawer-stack">
              <div style="display:grid;grid-template-columns:1fr auto;gap:10px;align-items:end;">
                <div class="field" style="margin:0;">
                  <label for="hpImportTargetGroup">导入目标分组</label>
                  <select id="hpImportTargetGroup">
                    <option value="__auto__" ${defaultTargetGroup === '__auto__' ? 'selected' : ''}>按 OpenLucky 原分组自动归类</option>
                    ${portal.groups
                      .map(
                        (g) =>
                          `<option value="${esc(g.id)}" ${defaultTargetGroup === g.id ? 'selected' : ''}>全部导入到「${esc(g.name)}」</option>`
                      )
                      .join('')}
                  </select>
                </div>
                <label class="ios-switch" style="height:36px;">
                  <input type="checkbox" id="hpImportPinned" checked />
                  <span class="ios-switch-track"><span class="ios-switch-thumb"></span></span>
                  <span>固定到首页</span>
                </label>
              </div>

              <div class="hp-drawer-row" style="justify-content:space-between;font-size:12px;">
                <span class="muted">发现 <strong>${candidates.length}</strong> 个未收录的反代服务</span>
                <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;color:var(--text-secondary);">
                  <input type="checkbox" id="hpImportSelectAll" checked />
                  <span>全选</span>
                </label>
              </div>

              <div class="hp-import-list" id="hpImportList">
                ${candidates
                  .map(
                    (c, idx) => `
                  <label class="hp-import-item">
                    <input type="checkbox" class="hp-import-chk" data-idx="${idx}" checked />
                    <div class="hp-import-icon">
                      ${
                        c.icon
                          ? `<img src="${esc(c.icon)}" alt="${esc(c.name)}" data-fallback-text="${esc(c.name)}" loading="lazy" />`
                          : `<span style="font-size:11px;font-weight:700;color:var(--accent-text);">${esc(monogramFor(c.name))}</span>`
                      }
                    </div>
                    <div style="min-width:0;flex:1;">
                      <div style="font-size:13px;font-weight:600;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(c.name)}</div>
                      <div class="mono muted" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(c.href)}</div>
                    </div>
                    <span class="badge badge-neutral">${esc(c.groupName)}</span>
                  </label>
                `
                  )
                  .join('')}
              </div>

              <div class="hp-drawer-foot">
                <span class="muted" id="hpImportSelSummary" style="font-size:12px;">已选 ${candidates.length} 项</span>
                <div class="hp-drawer-row">
                  <button type="button" class="btn btn-tonal" id="hpImportCancel">取消</button>
                  <button type="button" class="btn btn-primary" id="hpImportConfirm">导入所选 (${candidates.length})</button>
                </div>
              </div>
            </div>
          `;

          attachImgFallback(bodyEl, 'img[data-fallback-text]', 'hp-tile-monogram');

          const selectAllEl = bodyEl.querySelector('#hpImportSelectAll');
          const confirmBtn = bodyEl.querySelector('#hpImportConfirm');
          const summaryEl = bodyEl.querySelector('#hpImportSelSummary');
          const checkboxes = [...bodyEl.querySelectorAll('.hp-import-chk')];

          const updateSelState = () => {
            const count = checkboxes.filter((el) => el.checked).length;
            if (selectAllEl) {
              selectAllEl.checked = count === checkboxes.length;
              selectAllEl.indeterminate = count > 0 && count < checkboxes.length;
            }
            if (summaryEl) summaryEl.textContent = `已选 ${count} 项`;
            if (confirmBtn) {
              confirmBtn.textContent = `导入所选 (${count})`;
              confirmBtn.disabled = count === 0;
            }
          };

          selectAllEl?.addEventListener('change', () => {
            checkboxes.forEach((chk) => {
              chk.checked = selectAllEl.checked;
            });
            updateSelState();
          });

          checkboxes.forEach((chk) => chk.addEventListener('change', updateSelState));
          bodyEl.querySelector('#hpImportCancel')?.addEventListener('click', () => closeDrawer(false));

          confirmBtn?.addEventListener('click', async () => {
            const checked = checkboxes
              .filter((el) => el.checked)
              .map((el) => candidates[Number(el.dataset.idx)])
              .filter(Boolean);
            if (!checked.length) {
              toast('请至少勾选一个服务', 'warn');
              return;
            }

            const targetChoice = bodyEl.querySelector('#hpImportTargetGroup')?.value || '__auto__';
            const shouldPin = Boolean(bodyEl.querySelector('#hpImportPinned')?.checked);
            const nextGroups = [...portal.groups];
            const nextServices = [...portal.services];

            for (const c of checked) {
              if (nextServices.length >= 300) break;
              let grp = null;
              if (targetChoice !== '__auto__') {
                grp = nextGroups.find((g) => g.id === targetChoice) || nextGroups[0];
              } else {
                grp = nextGroups.find((g) => g.name === c.groupName);
                if (!grp && nextGroups.length < 30) {
                  grp = { id: genId('grp'), name: c.groupName };
                  nextGroups.push(grp);
                }
                if (!grp) grp = nextGroups[0];
              }

              nextServices.push({
                id: genId('svc'),
                name: c.name,
                href: c.href,
                groupId: grp.id,
                icon: c.icon,
                pinned: shouldPin,
              });
            }

            const addedCount = nextServices.length - portal.services.length;
            const ok = await persistPortal(
              { ...portal, groups: nextGroups, services: nextServices },
              `已从 OpenLucky 导入 ${addedCount} 个服务`,
              { refreshStatus: true }
            );
            if (ok) closeDrawer(false);
          });
        } catch (err) {
          bodyEl.innerHTML = `
            <div class="empty-state" style="padding:28px 14px;">
              <div class="empty-state-title">读取 OpenLucky 失败</div>
              <div class="empty-state-desc">${esc(err?.message || '请稍后重试')}</div>
            </div>
          `;
        }
      },
    });
  }

  /* --------------------------------------------------------------------------
   * Drag-and-Drop Helpers (Management Mode)
   * -------------------------------------------------------------------------- */
  function clearDragVisuals(container) {
    container.querySelectorAll('.is-dragging, .drop-before, .drop-after, .is-drop-target').forEach((el) => {
      el.classList.remove('is-dragging', 'drop-before', 'drop-after', 'is-drop-target');
    });
  }

  function bindDragAndDrop(sectionsEl) {
    if (!manageMode) return;

    sectionsEl.querySelectorAll('.hp-tile[data-service-id]').forEach((tile) => {
      const svcId = tile.getAttribute('data-service-id');
      const grpId = tile.getAttribute('data-group-id');

      tile.addEventListener('dragstart', (e) => {
        if (e.target.closest('.hp-tile-actions')) {
          e.preventDefault();
          return;
        }
        dragServiceId = svcId;
        dropTargetServiceId = null;
        dropTargetGroupId = grpId;
        tile.classList.add('is-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', svcId);
        }
      });

      tile.addEventListener('dragend', () => {
        clearDragVisuals(sectionsEl);
        dragServiceId = null;
        dropTargetServiceId = null;
        dropTargetGroupId = null;
        justDragged = true;
        setTimeout(() => {
          justDragged = false;
        }, 120);
      });

      tile.addEventListener('dragover', (e) => {
        if (!dragServiceId || dragServiceId === svcId) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';

        const rect = tile.getBoundingClientRect();
        const isAfter = e.clientX > rect.left + rect.width / 2;
        const pos = isAfter ? 'after' : 'before';

        if (dropTargetServiceId !== svcId || dropPosition !== pos) {
          sectionsEl.querySelectorAll('.drop-before, .drop-after, .is-drop-target').forEach((el) => {
            el.classList.remove('drop-before', 'drop-after', 'is-drop-target');
          });
          dropTargetServiceId = svcId;
          dropPosition = pos;
          dropTargetGroupId = grpId;
          tile.classList.add(pos === 'after' ? 'drop-after' : 'drop-before');
          tile.closest('.hp-section')?.classList.add('is-drop-target');
        }
      });

      tile.addEventListener('drop', async (e) => {
        if (!dragServiceId) return;
        e.preventDefault();
        e.stopPropagation();
        const dragged = dragServiceId;
        const targetGrp = grpId;
        const targetSvc = svcId;
        const pos = dropPosition;
        clearDragVisuals(sectionsEl);
        dragServiceId = null;
        dropTargetServiceId = null;
        dropTargetGroupId = null;
        await reorderOrMoveService(dragged, targetGrp, targetSvc, pos);
      });
    });

    sectionsEl.querySelectorAll('.hp-section[data-group-id]').forEach((sectionEl) => {
      const grpId = sectionEl.getAttribute('data-group-id');

      sectionEl.addEventListener('dragover', (e) => {
        if (!dragServiceId) return;
        if (e.target.closest('.hp-tile[data-service-id]')) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        sectionsEl.querySelectorAll('.drop-before, .drop-after, .is-drop-target').forEach((el) => {
          el.classList.remove('drop-before', 'drop-after', 'is-drop-target');
        });
        dropTargetServiceId = null;
        dropTargetGroupId = grpId;
        sectionEl.classList.add('is-drop-target');
      });

      sectionEl.addEventListener('dragleave', (e) => {
        if (!sectionEl.contains(e.relatedTarget)) {
          sectionEl.classList.remove('is-drop-target');
        }
      });

      sectionEl.addEventListener('drop', async (e) => {
        if (!dragServiceId) return;
        if (e.target.closest('.hp-tile[data-service-id]')) return;
        e.preventDefault();
        const dragged = dragServiceId;
        clearDragVisuals(sectionsEl);
        dragServiceId = null;
        dropTargetServiceId = null;
        dropTargetGroupId = null;
        await reorderOrMoveService(dragged, grpId, null, 'after');
      });
    });
  }

  /* --------------------------------------------------------------------------
   * Render Sections (called independently on search so input keeps focus)
   * -------------------------------------------------------------------------- */
  function renderSectionsOnly() {
    const sectionsEl = hostEl.querySelector('#hpSectionsHost');
    if (!sectionsEl) return;

    const kw = searchQuery.trim().toLowerCase();
    const isFiltering = Boolean(kw) || pinnedOnly;
    const allServices = portal.services || [];
    const fallbackGroupId = portal.groups[0]?.id || 'default';
    const validGroupIds = new Set(portal.groups.map((g) => g.id));

    const matchesService = (svc) => {
      if (pinnedOnly && !svc.pinned) return false;
      if (!kw) return true;
      return (
        String(svc.name || '').toLowerCase().includes(kw) ||
        String(svc.href || '').toLowerCase().includes(kw) ||
        String(svc.description || '').toLowerCase().includes(kw) ||
        hostFromHref(svc.href).toLowerCase().includes(kw)
      );
    };

    const groupedServices = new Map(portal.groups.map((g) => [g.id, []]));
    for (const svc of allServices) {
      if (!matchesService(svc)) continue;
      const targetGid = validGroupIds.has(svc.groupId) ? svc.groupId : fallbackGroupId;
      groupedServices.get(targetGid)?.push(svc);
    }

    const visibleGroups = portal.groups.filter((g) => {
      if (activeGroupId !== 'all') return g.id === activeGroupId;
      if (isFiltering) return (groupedServices.get(g.id)?.length || 0) > 0;
      return true;
    });

    const totalMatched = visibleGroups.reduce(
      (acc, g) => acc + (groupedServices.get(g.id)?.length || 0),
      0
    );

    if (!visibleGroups.length || (isFiltering && totalMatched === 0)) {
      sectionsEl.innerHTML = `
        <div class="hp-empty-panel">
          <div class="empty-state">
            <div class="empty-state-title">没有匹配的服务入口</div>
            <div class="empty-state-desc">
              ${
                kw || pinnedOnly
                  ? '可尝试清空搜索词或关闭「仅看首页固定」筛选'
                  : isPluginEnabled('openlucky')
                    ? '点击右上角「+ 新增服务」或「从 OpenLucky 导入」添加你的常用服务'
                    : '点击右上角「+ 新增服务」添加你的常用服务'
              }
            </div>
            ${
              kw || pinnedOnly || activeGroupId !== 'all'
                ? `<div style="margin-top:12px;"><button type="button" class="btn btn-tonal btn-sm" id="hpResetFiltersBtn">重置全部筛选</button></div>`
                : ''
            }
          </div>
        </div>
      `;
      sectionsEl.querySelector('#hpResetFiltersBtn')?.addEventListener('click', () => {
        searchQuery = '';
        pinnedOnly = false;
        activeGroupId = 'all';
        renderShell();
      });
      return;
    }

    const groupIndexById = new Map(portal.groups.map((g, idx) => [g.id, idx]));
    const totalGroups = portal.groups.length;

    const hasNonEmptyGroup = visibleGroups.some((g) => (groupedServices.get(g.id)?.length || 0) > 0);

    sectionsEl.innerHTML = visibleGroups
      .map((group) => {
        const items = groupedServices.get(group.id) || [];
        const gIdx = groupIndexById.get(group.id) ?? 0;
        const isFirst = gIdx === 0;
        const isLast = gIdx === totalGroups - 1;
        const canDeleteGroup = totalGroups > 1;

        if (!items.length && !manageMode && activeGroupId === 'all' && hasNonEmptyGroup) {
          return `
            <section class="hp-section is-empty-compact" data-group-id="${esc(group.id)}">
              <header class="hp-section-head">
                <div class="hp-section-title-wrap">
                  <span class="hp-section-accent" aria-hidden="true"></span>
                  <h2 class="hp-section-title">${esc(group.name)}</h2>
                  <span class="hp-section-count">0</span>
                  <span class="hp-empty-inline-note">暂无服务</span>
                </div>
                <div class="hp-section-controls" style="opacity:1;pointer-events:auto;">
                  <button type="button" class="hp-sec-btn" data-add-to-group="${esc(group.id)}" title="向此分组添加服务">+ 添加</button>
                </div>
              </header>
            </section>
          `;
        }

        const tilesHtml = items.length
          ? items
              .map((svc) => {
                const href = safeUrl(svc.href);
                const icon = safeUrl(svc.icon, { allowRelative: true });
                const subtitle = svc.description || hostFromHref(svc.href);
                const stMeta = getServiceStatusMeta(svc.id);
                const linkAttrs = href
                  ? `href="${esc(href)}" target="_blank" rel="noopener noreferrer"`
                  : '';
                const linkTag = href ? 'a' : 'div';

                return `
                  <article class="hp-tile ${focusedServiceId === svc.id ? 'is-focused-highlight' : ''}" data-service-id="${esc(svc.id)}" data-group-id="${esc(group.id)}" ${manageMode ? 'draggable="true"' : ''}>
                    <span class="hp-drag-handle" title="拖拽排序或跨分组移动" aria-hidden="true">⋮⋮</span>
                    <${linkTag} class="hp-tile-link" ${linkAttrs} title="${esc(svc.name)} · ${esc(svc.href)}">
                      <div class="hp-tile-icon">
                        ${
                          icon
                            ? `<img src="${esc(icon)}" alt="${esc(svc.name)}" data-fallback-text="${esc(svc.name)}" loading="lazy" />`
                            : `<span class="hp-tile-monogram" aria-hidden="true">${esc(monogramFor(svc.name))}</span>`
                        }
                        <span class="hp-status-dot ${stMeta.cls}" data-status-dot="${esc(svc.id)}" title="${esc(stMeta.title)}" aria-label="${esc(stMeta.title)}"></span>
                      </div>
                      <div class="hp-tile-body">
                        <div class="hp-tile-name-row">
                          <span class="hp-tile-name">${esc(svc.name)}</span>
                          ${
                            svc.pinned
                              ? `<span class="hp-pin-icon" title="已固定到首页" aria-label="已固定到首页">${SVG_STAR_FILLED}</span>`
                              : ''
                          }
                        </div>
                        <div class="hp-tile-desc">${esc(subtitle)}</div>
                      </div>
                    </${linkTag}>
                    <div class="hp-tile-actions" role="toolbar" aria-label="${esc(svc.name)} 快捷操作">
                      <button type="button" class="hp-act-btn ${svc.pinned ? 'is-pinned' : ''}" data-act-pin="${esc(svc.id)}" title="${svc.pinned ? '取消固定到首页' : '固定到首页'}" aria-label="${svc.pinned ? '取消固定到首页' : '固定到首页'}">
                        ${svc.pinned ? SVG_STAR_FILLED : SVG_STAR_OUTLINE}
                      </button>
                      ${
                        isPluginEnabled('iconhub')
                          ? `<button type="button" class="hp-act-btn" data-act-icon="${esc(svc.id)}" title="更换 IconHub 图标" aria-label="更换图标">
                        ${SVG_IMAGE}
                      </button>`
                          : ''
                      }
                      <button type="button" class="hp-act-btn" data-act-edit="${esc(svc.id)}" title="编辑服务" aria-label="编辑服务">
                        ${SVG_EDIT}
                      </button>
                      <button type="button" class="hp-act-btn is-danger" data-act-delete="${esc(svc.id)}" title="删除服务" aria-label="删除服务">
                        ${SVG_DELETE}
                      </button>
                    </div>
                  </article>
                `;
              })
              .join('')
          : `
            <div class="hp-group-empty">
              <span>${manageMode ? '暂无服务，可将其他卡片拖入此分组，或点击右侧添加' : '当前分组暂无服务入口'}</span>
              <button type="button" class="btn btn-tonal btn-sm" data-add-to-group="${esc(group.id)}">+ 添加到此组</button>
            </div>
          `;

        return `
          <section class="hp-section" data-group-id="${esc(group.id)}">
            <header class="hp-section-head">
              <div class="hp-section-title-wrap">
                <span class="hp-section-accent" aria-hidden="true"></span>
                <h2 class="hp-section-title">${esc(group.name)}</h2>
                <span class="hp-section-count">${items.length}</span>
              </div>
              <div class="hp-section-controls">
                <button type="button" class="hp-sec-btn" data-add-to-group="${esc(group.id)}" title="向此分组添加服务">+ 添加到此组</button>
                <button type="button" class="hp-sec-btn" data-rename-group="${esc(group.id)}" title="重命名分组">重命名</button>
                <button type="button" class="hp-sec-btn is-icon" data-move-group-up="${esc(group.id)}" ${isFirst ? 'disabled' : ''} title="上移分组" aria-label="上移分组">↑</button>
                <button type="button" class="hp-sec-btn is-icon" data-move-group-down="${esc(group.id)}" ${isLast ? 'disabled' : ''} title="下移分组" aria-label="下移分组">↓</button>
                <button type="button" class="hp-sec-btn is-danger" data-delete-group="${esc(group.id)}" ${canDeleteGroup ? '' : 'disabled'} title="删除分组">删除分组</button>
              </div>
            </header>
            <div class="hp-service-grid" data-drop-group-id="${esc(group.id)}">
              ${tilesHtml}
            </div>
          </section>
        `;
      })
      .join('');

    attachImgFallback(sectionsEl, 'img[data-fallback-text]', 'hp-tile-monogram');

    // Guard accidental navigation right after drag-and-drop
    sectionsEl.querySelectorAll('.hp-tile-link').forEach((link) => {
      link.addEventListener('click', (e) => {
        if (justDragged) {
          e.preventDefault();
          e.stopPropagation();
        }
      });
    });

    // Tile quick actions (always stop propagation)
    sectionsEl.querySelectorAll('[data-act-pin]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleServicePin(btn.getAttribute('data-act-pin'));
      });
    });

    sectionsEl.querySelectorAll('[data-act-icon]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openIconPickerDrawer(btn.getAttribute('data-act-icon'));
      });
    });

    sectionsEl.querySelectorAll('[data-act-edit]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openServiceDrawer(btn.getAttribute('data-act-edit'));
      });
    });

    sectionsEl.querySelectorAll('[data-act-delete]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        deleteService(btn.getAttribute('data-act-delete'));
      });
    });

    // Inline section header management actions
    sectionsEl.querySelectorAll('[data-add-to-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openServiceDrawer(null, btn.getAttribute('data-add-to-group'));
      });
    });

    sectionsEl.querySelectorAll('[data-rename-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openGroupManagerDrawer(btn.getAttribute('data-rename-group'));
      });
    });

    sectionsEl.querySelectorAll('[data-move-group-up]').forEach((btn) => {
      btn.addEventListener('click', () => {
        moveGroup(btn.getAttribute('data-move-group-up'), -1);
      });
    });

    sectionsEl.querySelectorAll('[data-move-group-down]').forEach((btn) => {
      btn.addEventListener('click', () => {
        moveGroup(btn.getAttribute('data-move-group-down'), 1);
      });
    });

    sectionsEl.querySelectorAll('[data-delete-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        deleteGroup(btn.getAttribute('data-delete-group'));
      });
    });

    bindDragAndDrop(sectionsEl);
  }

  /* --------------------------------------------------------------------------
   * Render Full Portal Shell
   * -------------------------------------------------------------------------- */
  function renderShell() {
    if (destroyed) return;
    const totalSvcs = portal.services?.length || 0;
    const totalGroups = portal.groups?.length || 0;
    const pinnedCount = (portal.services || []).filter((s) => s.pinned).length;

    const groupCounts = new Map(portal.groups.map((g) => [g.id, 0]));
    const fallbackGroupId = portal.groups[0]?.id || 'default';
    for (const s of portal.services || []) {
      const gid = groupCounts.has(s.groupId) ? s.groupId : fallbackGroupId;
      groupCounts.set(gid, (groupCounts.get(gid) || 0) + 1);
    }

    hostEl.innerHTML = `
      <div class="hp-portal ${manageMode ? 'is-manage-mode' : ''}" id="hpPortalRoot">
        <header class="hp-portal-header">
          <div class="hp-header-brand">
            <h1 class="hp-greeting">我的服务</h1>
            <p class="hp-summary">
              共 <strong>${totalSvcs}</strong> 项服务 · <strong>${totalGroups}</strong> 个分组 · 首页固定 <strong>${pinnedCount}</strong> 项
            </p>
          </div>

          <div class="hp-header-tools">
            <div class="hp-search-wrap">
              ${SVG_SEARCH}
              <input
                class="input hp-search-input"
                id="hpSearchInput"
                type="text"
                placeholder="搜索服务名称、简介或域名…"
                value="${esc(searchQuery)}"
                aria-label="搜索服务"
              />
              ${
                searchQuery
                  ? `<button type="button" class="hp-search-clear" id="hpSearchClearBtn" title="清空搜索" aria-label="清空搜索">✕</button>`
                  : ''
              }
            </div>

            <label class="ios-switch compact hp-manage-switch" title="开启后常驻显示编辑、删除与拖拽排序控件">
              <input type="checkbox" id="hpManageModeToggle" ${manageMode ? 'checked' : ''} />
              <span class="ios-switch-track"><span class="ios-switch-thumb"></span></span>
              <span>管理模式</span>
            </label>

            <div class="hp-header-actions">
              <button type="button" class="btn btn-primary btn-sm" id="hpNewSvcBtn">+ 新增服务</button>
              <button type="button" class="btn btn-tonal btn-sm" id="hpManageGroupsBtn">管理分组</button>
              ${
                isPluginEnabled('openlucky')
                  ? `<button type="button" class="btn btn-tonal btn-sm" id="hpImportOlBtn">从 OpenLucky 导入</button>`
                  : ''
              }
            </div>
          </div>
        </header>

        ${
          portal.sourceWarning && !dismissedWarning
            ? `
          <div class="hp-warning-banner" role="status">
            <span>${esc(portal.sourceWarning)}</span>
            <button type="button" class="btn btn-ghost btn-sm" id="hpDismissWarnBtn">知道了</button>
          </div>
        `
            : ''
        }

        <nav class="hp-filter-bar" aria-label="分组快速筛选">
          <div class="hp-group-pills">
            <button type="button" class="hp-group-pill ${activeGroupId === 'all' ? 'active' : ''}" data-hp-group="all">
              <span>全部</span>
              <span class="hp-group-pill-count">${totalSvcs}</span>
            </button>
            ${portal.groups
              .map(
                (g) => `
              <button type="button" class="hp-group-pill ${activeGroupId === g.id ? 'active' : ''}" data-hp-group="${esc(g.id)}">
                <span>${esc(g.name)}</span>
                <span class="hp-group-pill-count">${groupCounts.get(g.id) || 0}</span>
              </button>
            `
              )
              .join('')}
          </div>

          <div class="hp-filter-right">
            <span class="hp-manage-hint">⋮⋮ 拖拽卡片可排序或跨分组移动</span>
            <button type="button" class="hp-status-refresh-btn ${statusChecking ? 'is-spinning' : ''}" id="hpRefreshStatusBtn" title="刷新全部服务在线状态" aria-label="刷新在线状态" ${statusChecking ? 'disabled' : ''}>
              ${SVG_REFRESH}
              <span>检测状态</span>
            </button>
            <button type="button" class="hp-pin-filter-pill ${pinnedOnly ? 'active' : ''}" id="hpPinnedOnlyBtn" aria-pressed="${pinnedOnly ? 'true' : 'false'}">
              <span class="hp-pin-filter-star" aria-hidden="true">${pinnedOnly ? '★' : '☆'}</span>
              <span>仅看首页固定</span>
              <span class="hp-group-pill-count">${pinnedCount}</span>
            </button>
          </div>
        </nav>

        <div class="hp-sections" id="hpSectionsHost"></div>
      </div>
    `;

    // Bind header controls
    const searchInput = hostEl.querySelector('#hpSearchInput');
    const syncClearBtn = () => {
      const wrap = searchInput?.parentElement;
      if (!wrap) return;
      let clearBtn = wrap.querySelector('#hpSearchClearBtn');
      if (searchQuery && !clearBtn) {
        clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.id = 'hpSearchClearBtn';
        clearBtn.className = 'hp-search-clear';
        clearBtn.title = '清空搜索';
        clearBtn.setAttribute('aria-label', '清空搜索');
        clearBtn.textContent = '✕';
        clearBtn.addEventListener('click', () => {
          searchQuery = '';
          if (searchInput) {
            searchInput.value = '';
            searchInput.focus();
          }
          clearBtn.remove();
          renderSectionsOnly();
        });
        wrap.appendChild(clearBtn);
      } else if (!searchQuery && clearBtn) {
        clearBtn.remove();
      }
    };

    searchInput?.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      syncClearBtn();
      renderSectionsOnly();
    });

    hostEl.querySelector('#hpSearchClearBtn')?.addEventListener('click', () => {
      searchQuery = '';
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      hostEl.querySelector('#hpSearchClearBtn')?.remove();
      renderSectionsOnly();
    });

    hostEl.querySelector('#hpManageModeToggle')?.addEventListener('change', (e) => {
      manageMode = Boolean(e.target.checked);
      hostEl.querySelector('#hpPortalRoot')?.classList.toggle('is-manage-mode', manageMode);
      renderSectionsOnly();
    });

    hostEl.querySelector('#hpNewSvcBtn')?.addEventListener('click', () => openServiceDrawer(null));
    hostEl.querySelector('#hpManageGroupsBtn')?.addEventListener('click', () => openGroupManagerDrawer(null));
    hostEl.querySelector('#hpImportOlBtn')?.addEventListener('click', openOpenLuckyImportDrawer);

    hostEl.querySelector('#hpDismissWarnBtn')?.addEventListener('click', () => {
      dismissedWarning = true;
      hostEl.querySelector('.hp-warning-banner')?.remove();
    });

    // Group filter pills
    hostEl.querySelectorAll('[data-hp-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextGroup = btn.getAttribute('data-hp-group') || 'all';
        if (activeGroupId === nextGroup) return;
        activeGroupId = nextGroup;
        hostEl.querySelectorAll('[data-hp-group]').forEach((b) =>
          b.classList.toggle('active', b.getAttribute('data-hp-group') === activeGroupId)
        );
        renderSectionsOnly();
      });
    });

    // Manual online status refresh
    hostEl.querySelector('#hpRefreshStatusBtn')?.addEventListener('click', () => {
      loadPortalStatuses({ refresh: true });
    });

    // Pinned-only toggle pill
    hostEl.querySelector('#hpPinnedOnlyBtn')?.addEventListener('click', () => {
      pinnedOnly = !pinnedOnly;
      const btn = hostEl.querySelector('#hpPinnedOnlyBtn');
      if (btn) {
        btn.classList.toggle('active', pinnedOnly);
        btn.setAttribute('aria-pressed', pinnedOnly ? 'true' : 'false');
        const star = btn.querySelector('.hp-pin-filter-star');
        if (star) star.textContent = pinnedOnly ? '★' : '☆';
      }
      renderSectionsOnly();
    });

    renderSectionsOnly();
  }

  await loadData();

  return () => {
    destroyed = true;
    if (focusHighlightTimer) clearTimeout(focusHighlightTimer);
  };
}
