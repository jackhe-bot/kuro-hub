/**
 * HomeNet Hub — 往来账 (Personal Ledger · Secondary PIN Protected Desktop Workbench)
 * Gate: First-time PIN setup / 15-min Session Unlock / Auto 423 Relock Guard
 * Tabs:
 *   1. 时间线流水 — 精简卡片时间线 + 同批次组还款合并 + 分组筛选 + 分页 + 详情抽屉
 *   2. 联系人汇总 — 联系人汇总表 + 联系人详情抽屉（含 TA 的借款分组与合并时间线）
 *   3. 借款分组 — 状态/联系人筛选 + 给此组记一笔 + 整笔组还款 & OVERPAY 确认 & 原子撤销
 */

import { apiDelete, apiGet, apiPost, apiPut } from '../api.js';
import {
  badgeHtml,
  closeDrawer,
  closeModal,
  confirmAction,
  emptyStateHtml,
  esc,
  openDrawer,
  openModal,
  renderViewLoadingStageHtml,
  safeUrl,
  toast,
} from '../components.js';
import {
  downloadAuthedFile,
  formatYuan,
  formatYuanPlain,
  openImageLightbox,
  parseYuanToCents,
  todayIsoDate,
  uploadPersonalImage,
  validatePinInput,
} from '../personal-utils.js';
import { bindPager, pageInfo, pagerHtml } from '../pagination.js';

const MAX_LEDGER_IMAGES = 3;

const KIND_META = {
  lend: { label: '借出', tone: 'teal', amountCls: 'ps-amount-lend', sign: '' },
  collect: { label: '收到还款', tone: 'ok', amountCls: 'ps-amount-in', sign: '+' },
  borrow: { label: '借入', tone: 'warn', amountCls: 'ps-amount-borrow', sign: '' },
  repay: { label: '归还借款', tone: 'danger', amountCls: 'ps-amount-out', sign: '-' },
  gift_out: { label: '送礼', tone: 'indigo', amountCls: 'ps-amount-gift', sign: '-' },
  gift_in: { label: '收礼', tone: 'accent', amountCls: 'ps-amount-in', sign: '+' },
};

const KIND_ORDER = ['lend', 'collect', 'borrow', 'repay', 'gift_out', 'gift_in'];
const DEFAULT_CHANNELS = ['微信', '支付宝', '云闪付', '银行卡', '现金', '转账', '红包', '其他'];

const LOCK_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2.5"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
const SHIELD_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg>`;
const GROUP_ICON_SVG = `<svg class="ps-lc-group-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`;
const ATTACH_ICON_SVG = `<svg class="ps-tl-att-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`;

function channelOptionsFor(currentChannel = '') {
  const list = DEFAULT_CHANNELS.slice();
  if (currentChannel && !list.includes(currentChannel)) {
    list.unshift(currentChannel);
  }
  return list;
}

function formatUnlockRemaining(expiresAt) {
  if (!expiresAt) return '';
  const diffMs = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return '即将锁定';
  const mins = Math.max(1, Math.ceil(diffMs / 60000));
  return `剩余约 ${mins} 分钟`;
}

function isGroupSettled(g) {
  return Boolean(g && Number(g.totalAmount || 0) > 0 && Number(g.remainingAmount || 0) === 0);
}

export async function renderView(hostEl) {
  let destroyed = false;
  let searchTimer = null;

  // Lock state
  let checkingLock = true;
  let lockState = { pinConfigured: false, unlocked: false, expiresAt: null };
  let lockError = '';
  let lockSubmitting = false;

  // Workbench data
  let loadingOverview = false;
  let overviewError = '';
  let overview = {
    summary: {
      totalLent: 0,
      totalCollected: 0,
      netReceivable: 0,
      totalBorrowed: 0,
      totalRepaid: 0,
      netPayable: 0,
      totalGiftOut: 0,
      totalGiftIn: 0,
      contactCount: 0,
      entryCount: 0,
    },
    contacts: [],
    entries: [],
    groups: [],
    categories: [],
  };
  let allEntriesCache = [];

  // UI filters, pagination & tabs
  let activeTab = 'entries'; // entries | contacts | groups
  let filterQ = '';
  let filterPerson = '';
  let filterKind = '';
  let filterGroupId = '';
  let entriesPage = 1;
  let entriesPageSize = 10;
  let contactSearch = '';
  let groupFilterStatus = 'all'; // all | unsettled | settled
  let groupFilterPerson = '';

  /* ==========================================================================
   * Data Lookup & Timeline Aggregation Helpers
   * ========================================================================== */
  function findGroupById(gid) {
    if (!gid) return null;
    return (overview.groups || []).find((g) => g.id === gid) || null;
  }

  function findEntryById(eid) {
    if (!eid) return null;
    return (
      allEntriesCache.find((e) => e.id === eid) ||
      (overview.entries || []).find((e) => e.id === eid) ||
      null
    );
  }

  function findGroupPaymentMeta(groupPaymentId) {
    if (!groupPaymentId) return { group: null, payment: null };
    for (const grp of overview.groups || []) {
      const payment = (grp.payments || []).find((p) => p.id === groupPaymentId);
      if (payment) return { group: grp, payment };
    }
    return { group: null, payment: null };
  }

  /**
   * Build unified display timeline items:
   * - Regular entries remain { type: 'entry', id, entry }
   * - Entries sharing a non-empty groupPaymentId collapse into 1 { type: 'group_payment', ... } item
   */
  function buildTimelineItems(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const items = [];
    const seenGp = new Set();

    for (const e of list) {
      if (!e.groupPaymentId) {
        items.push({ type: 'entry', id: e.id, entry: e });
        continue;
      }
      const gpId = e.groupPaymentId;
      if (seenGp.has(gpId)) continue;
      seenGp.add(gpId);

      // Pull full sibling children from allEntriesCache so totals/splits stay complete
      let children = allEntriesCache.filter((x) => x.groupPaymentId === gpId);
      if (!children.length) {
        children = list.filter((x) => x.groupPaymentId === gpId);
      }

      const { group: metaGrp, payment } = findGroupPaymentMeta(gpId);
      const groupId = e.groupId || payment?.groupId || metaGrp?.id || '';
      const group = metaGrp || findGroupById(groupId);

      const totalAmount = children.reduce((sum, c) => sum + Number(c.amount || 0), 0);
      const imageSet = [];
      for (const c of children) {
        for (const rawUrl of Array.isArray(c.images) ? c.images : []) {
          if (rawUrl && !imageSet.includes(rawUrl)) imageSet.push(rawUrl);
        }
      }

      items.push({
        type: 'group_payment',
        id: `gp:${gpId}`,
        groupPaymentId: gpId,
        groupId,
        group,
        payment,
        person: payment?.person || e.person,
        kind: e.kind, // 'collect' | 'repay'
        date: payment?.date || e.date || '',
        channel: payment?.channel || e.channel || '其他',
        note: String(payment?.note || e.note || '').trim(),
        totalAmount,
        children,
        images: imageSet,
        createdAt: payment?.createdAt || e.createdAt || '',
      });
    }
    return items;
  }

  function extractTimelineYear(item) {
    const rawDate =
      item?.type === 'group_payment'
        ? String(item.date || item.createdAt || '')
        : String(item?.entry?.date || item?.entry?.createdAt || '');
    const m = rawDate.trim().match(/^(\d{4})/);
    return m ? m[1] : '未标注年份';
  }

  function resolveTimelineDotTone(item) {
    if (item?.type === 'group_payment') {
      return item.kind === 'repay' ? 'amber' : 'emerald';
    }
    const kind = item?.entry?.kind || '';
    if (kind === 'lend') return 'blue';
    if (kind === 'collect') return 'emerald';
    if (kind === 'borrow' || kind === 'repay') return 'amber';
    if (kind === 'gift_out' || kind === 'gift_in') return 'violet';
    return 'blue';
  }

  function renderTimelineGridCardHtml(item) {
    const dotTone = resolveTimelineDotTone(item);

    if (item.type === 'group_payment') {
      const isRepay = item.kind === 'repay';
      const amountCls = isRepay ? 'ps-amount-out' : 'ps-amount-in';
      const sign = isRepay ? '-' : '+';
      const statusText = isRepay ? '整笔归还' : '整笔收款';
      const validImgCount = item.images
        .map((u) => safeUrl(u, { allowRelative: true }))
        .filter(Boolean).length;
      const hasFooterActions = validImgCount > 0;

      return `
        <article class="ps-tl-card tone-${esc(dotTone)}" data-open-gp-detail="${esc(item.groupPaymentId)}" role="button" tabindex="0">
          <div class="ps-tl-card-rail">
            <div class="ps-tl-rail-node">
              <span class="ps-tl-dot tone-${esc(dotTone)}" aria-hidden="true"></span>
              <span class="ps-tl-date mono">${esc(item.date || '—')}</span>
              ${badgeHtml('组还款', isRepay ? 'warn' : 'ok')}
            </div>
            <span class="ps-tl-rail-status is-${isRepay ? 'warn' : 'settled'}">${esc(statusText)}</span>
          </div>

          <div class="ps-tl-body-top">
            <div class="ps-tl-who">
              <button type="button" class="ps-lc-person ps-tl-person" data-open-contact="${esc(item.person)}" title="查看 ${esc(item.person)} 详情">${esc(item.person)}</button>
              <div class="ps-tl-who-pills">
                ${
                  item.group
                    ? `<button type="button" class="ps-lc-group-pill" data-card-filter-group="${esc(item.group.id)}" title="筛选分组：${esc(item.group.name)}">${GROUP_ICON_SVG}<span>${esc(item.group.name)}</span></button>`
                    : ''
                }
                <span class="ps-tl-split-pill">分摊 ${esc(String(item.children.length))} 笔</span>
              </div>
            </div>
            <div class="ps-tl-amount-box">
              <div class="ps-tl-amount ${amountCls}">${sign}${esc(formatYuan(item.totalAmount))}</div>
              <div class="ps-tl-substatus ${isRepay ? '' : 'is-settled'}">${esc(statusText)}</div>
            </div>
          </div>

          <div class="ps-tl-meta-box">
            <div class="ps-tl-meta-tags">
              <span class="ps-lc-channel">${esc(item.channel || '其他')}</span>
              <span class="ps-lc-split-tag">合并归还 ${esc(String(item.children.length))} 笔借款</span>
            </div>
            ${
              item.note
                ? `<div class="ps-tl-note" title="${esc(item.note)}">${esc(item.note)}</div>`
                : ''
            }
          </div>

          <div class="ps-tl-foot ${hasFooterActions ? '' : 'is-minimal'}">
            <div class="ps-tl-foot-left">
              ${
                validImgCount
                  ? `<span class="ps-tl-att" title="附带 ${validImgCount} 张凭证">${ATTACH_ICON_SVG}<span>${validImgCount}</span></span>`
                  : ''
              }
            </div>
            <div class="ps-tl-foot-right">
              <span class="ps-tl-detail-cue">详情 ›</span>
            </div>
          </div>
        </article>
      `;
    }

    const e = item.entry;
    const meta = KIND_META[e.kind] || { label: e.kind, tone: 'neutral', amountCls: '', sign: '' };
    const isPrincipal = e.kind === 'lend' || e.kind === 'borrow';
    const rem = isPrincipal ? Number(e.remainingAmount ?? e.amount) : 0;
    const paid = isPrincipal ? Number(e.paidAmount ?? 0) : 0;
    const grp = e.groupId ? findGroupById(e.groupId) : null;
    const parentEntry = e.parentId ? findEntryById(e.parentId) : null;
    const validImgCount = (Array.isArray(e.images) ? e.images : [])
      .map((u) => safeUrl(u, { allowRelative: true }))
      .filter(Boolean).length;

    let railStatusHtml = '';
    let subStatusHtml = '';
    if (isPrincipal) {
      if (rem <= 0) {
        railStatusHtml = `<span class="ps-tl-rail-status is-settled">已结清</span>`;
        subStatusHtml = `<div class="ps-tl-substatus is-settled">已结清</div>`;
      } else if (paid > 0) {
        const lbl = `${e.kind === 'lend' ? '待收' : '待还'} ${formatYuan(rem)}`;
        railStatusHtml = `<span class="ps-tl-rail-status is-${e.kind === 'lend' ? 'open' : 'warn'}">${e.kind === 'lend' ? '部分收回' : '部分归还'}</span>`;
        subStatusHtml = `<div class="ps-tl-substatus">${esc(lbl)}</div>`;
      } else {
        const lbl = `${e.kind === 'lend' ? '未收回' : '未归还'} ${formatYuan(rem)}`;
        railStatusHtml = `<span class="ps-tl-rail-status is-${e.kind === 'lend' ? 'open' : 'warn'}">${e.kind === 'lend' ? '待收回' : '待归还'}</span>`;
        subStatusHtml = `<div class="ps-tl-substatus">${esc(lbl)}</div>`;
      }
    } else if (e.categoryName) {
      railStatusHtml = `<span class="ps-tl-rail-status">${esc(e.categoryName)}</span>`;
    }

    const canQuickSettle = isPrincipal && rem > 0;
    const hasFooterActions = Boolean(validImgCount || canQuickSettle);

    return `
      <article class="ps-tl-card tone-${esc(dotTone)}" data-open-entry-detail="${esc(e.id)}" role="button" tabindex="0">
        <div class="ps-tl-card-rail">
          <div class="ps-tl-rail-node">
            <span class="ps-tl-dot tone-${esc(dotTone)}" aria-hidden="true"></span>
            <span class="ps-tl-date mono">${esc(e.date || '—')}</span>
            ${badgeHtml(meta.label, meta.tone)}
          </div>
          ${railStatusHtml}
        </div>

        <div class="ps-tl-body-top">
          <div class="ps-tl-who">
            <button type="button" class="ps-lc-person ps-tl-person" data-open-contact="${esc(e.person)}" title="查看 ${esc(e.person)} 详情">${esc(e.person)}</button>
            ${
              grp || (isPrincipal && e.categoryName)
                ? `<div class="ps-tl-who-pills">
                    ${
                      grp
                        ? `<button type="button" class="ps-lc-group-pill" data-card-filter-group="${esc(grp.id)}" title="筛选分组：${esc(grp.name)}">${GROUP_ICON_SVG}<span>${esc(grp.name)}</span></button>`
                        : ''
                    }
                    ${isPrincipal && e.categoryName ? `<span class="ps-lc-tag">${esc(e.categoryName)}</span>` : ''}
                  </div>`
                : ''
            }
          </div>
          <div class="ps-tl-amount-box">
            <div class="ps-tl-amount ${meta.amountCls}">${meta.sign}${esc(formatYuan(e.amount))}</div>
            ${subStatusHtml}
          </div>
        </div>

        <div class="ps-tl-meta-box">
          <div class="ps-tl-meta-tags">
            <span class="ps-lc-channel">${esc(e.channel || '其他')}</span>
            ${parentEntry ? `<span class="ps-lc-rel">关联 ${esc(parentEntry.date || '—')} 借款</span>` : ''}
          </div>
          ${
            e.note
              ? `<div class="ps-tl-note" title="${esc(e.note)}">${esc(e.note)}</div>`
              : ''
          }
        </div>

        <div class="ps-tl-foot ${hasFooterActions ? '' : 'is-minimal'}">
          <div class="ps-tl-foot-left">
            ${
              validImgCount
                ? `<span class="ps-tl-att" title="附带 ${validImgCount} 张凭证">${ATTACH_ICON_SVG}<span>${validImgCount}</span></span>`
                : ''
            }
          </div>
          <div class="ps-tl-foot-right">
            ${
              canQuickSettle
                ? `<button type="button" class="btn btn-tonal btn-sm ps-lc-quick-btn" data-quick-settle="${esc(e.id)}" data-settle-kind="${e.kind === 'lend' ? 'collect' : 'repay'}">${e.kind === 'lend' ? '收款' : '还款'}</button>`
                : ''
            }
            <span class="ps-tl-detail-cue">详情 ›</span>
          </div>
        </div>
      </article>
    `;
  }

  function renderTimelineYearGroupsHtml(pageItems) {
    const groupsMap = new Map();
    for (const item of pageItems) {
      const yr = extractTimelineYear(item);
      if (!groupsMap.has(yr)) groupsMap.set(yr, []);
      groupsMap.get(yr).push(item);
    }

    const sortedYears = [...groupsMap.keys()].sort((a, b) => {
      if (a === '未标注年份') return 1;
      if (b === '未标注年份') return -1;
      return Number(b) - Number(a);
    });

    return `
      <div class="ps-tl-years" id="psLedgerStreamList">
        ${sortedYears
          .map((yr) => {
            const items = groupsMap.get(yr) || [];
            const label = yr === '未标注年份' ? yr : `${yr} 年`;
            return `
              <section class="ps-tl-year-group" data-tl-year="${esc(yr)}">
                <header class="ps-tl-year-head">
                  <span class="ps-tl-year-node" aria-hidden="true"></span>
                  <div class="ps-tl-year-pill">
                    <strong class="ps-tl-year-num mono">${esc(label)}</strong>
                    <span class="ps-tl-year-sep" aria-hidden="true">·</span>
                    <span class="ps-tl-year-count">${esc(String(items.length))} 笔</span>
                  </div>
                  <span class="ps-tl-year-line" aria-hidden="true"></span>
                </header>
                <div class="ps-tl-grid">
                  ${items.map((item) => renderTimelineGridCardHtml(item)).join('')}
                </div>
              </section>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderTimelineCardHtml(item, { hidePerson = false, compact = false } = {}) {
    if (item.type === 'group_payment') {
      const isRepay = item.kind === 'repay';
      const toneCls = isRepay ? 'tone-group-payment-repay' : 'tone-group-payment';
      const amountCls = isRepay ? 'ps-amount-out' : 'ps-amount-in';
      const sign = isRepay ? '-' : '+';
      const validImgCount = item.images
        .map((u) => safeUrl(u, { allowRelative: true }))
        .filter(Boolean).length;

      return `
        <article class="ps-ledger-card ${toneCls} ${compact ? 'is-compact' : ''}" data-open-gp-detail="${esc(item.groupPaymentId)}" role="button" tabindex="0">
          <div class="ps-lc-main">
            <div class="ps-lc-top">
              <span class="ps-lc-date mono">${esc(item.date || '—')}</span>
              ${
                !hidePerson
                  ? `<button type="button" class="ps-lc-person" data-open-contact="${esc(item.person)}" title="查看 ${esc(item.person)} 详情">${esc(item.person)}</button>`
                  : ''
              }
              ${badgeHtml('组还款', 'accent')}
              ${
                item.group
                  ? `<button type="button" class="ps-lc-group-pill" data-card-filter-group="${esc(item.group.id)}" title="筛选分组：${esc(item.group.name)}">${GROUP_ICON_SVG}<span>${esc(item.group.name)}</span></button>`
                  : ''
              }
            </div>
            <div class="ps-lc-sub">
              <span class="ps-lc-channel">${esc(item.channel || '其他')}</span>
              <span class="ps-lc-split-tag">分摊至 ${item.children.length} 笔借款</span>
              ${item.note ? `<span class="ps-lc-note" title="${esc(item.note)}">${esc(item.note)}</span>` : ''}
              ${validImgCount ? `<span class="ps-lc-att" title="附带 ${validImgCount} 张凭证">📎 ${validImgCount}</span>` : ''}
            </div>
          </div>
          <div class="ps-lc-right">
            <div class="ps-lc-amount-col">
              <div class="ps-lc-amount ${amountCls}">${sign}${esc(formatYuan(item.totalAmount))}</div>
              <div class="ps-lc-status">${isRepay ? '整笔归还' : '整笔收款'}</div>
            </div>
            <span class="ps-lc-chevron" aria-hidden="true">›</span>
          </div>
        </article>
      `;
    }

    const e = item.entry;
    const meta = KIND_META[e.kind] || { label: e.kind, tone: 'neutral', amountCls: '', sign: '' };
    const isPrincipal = e.kind === 'lend' || e.kind === 'borrow';
    const rem = isPrincipal ? Number(e.remainingAmount ?? e.amount) : 0;
    const paid = isPrincipal ? Number(e.paidAmount ?? 0) : 0;
    const grp = e.groupId ? findGroupById(e.groupId) : null;
    const parentEntry = e.parentId ? findEntryById(e.parentId) : null;
    const validImgCount = (Array.isArray(e.images) ? e.images : [])
      .map((u) => safeUrl(u, { allowRelative: true }))
      .filter(Boolean).length;

    let statusHtml = '';
    if (isPrincipal) {
      if (rem <= 0) {
        statusHtml = `<div class="ps-lc-status is-settled">已结清</div>`;
      } else if (paid > 0) {
        statusHtml = `<div class="ps-lc-status">${e.kind === 'lend' ? '待收' : '待还'} ${esc(formatYuan(rem))}</div>`;
      } else {
        statusHtml = `<div class="ps-lc-status">${e.kind === 'lend' ? '未收回' : '未归还'} ${esc(formatYuan(rem))}</div>`;
      }
    }

    const hasSubLine = Boolean(e.channel || e.note || validImgCount || parentEntry);

    return `
      <article class="ps-ledger-card tone-${esc(e.kind)} ${compact ? 'is-compact' : ''}" data-open-entry-detail="${esc(e.id)}" role="button" tabindex="0">
        <div class="ps-lc-main">
          <div class="ps-lc-top">
            <span class="ps-lc-date mono">${esc(e.date || '—')}</span>
            ${
              !hidePerson
                ? `<button type="button" class="ps-lc-person" data-open-contact="${esc(e.person)}" title="查看 ${esc(e.person)} 详情">${esc(e.person)}</button>`
                : ''
            }
            ${badgeHtml(meta.label, meta.tone)}
            ${e.categoryName ? `<span class="ps-lc-tag">${esc(e.categoryName)}</span>` : ''}
            ${
              grp
                ? `<button type="button" class="ps-lc-group-pill" data-card-filter-group="${esc(grp.id)}" title="筛选分组：${esc(grp.name)}">${GROUP_ICON_SVG}<span>${esc(grp.name)}</span></button>`
                : ''
            }
          </div>
          ${
            hasSubLine
              ? `<div class="ps-lc-sub">
                  <span class="ps-lc-channel">${esc(e.channel || '其他')}</span>
                  ${parentEntry ? `<span class="ps-lc-rel">关联 ${esc(parentEntry.date || '—')} 借款</span>` : ''}
                  ${e.note ? `<span class="ps-lc-note" title="${esc(e.note)}">${esc(e.note)}</span>` : ''}
                  ${validImgCount ? `<span class="ps-lc-att" title="附带 ${validImgCount} 张凭证">📎 ${validImgCount}</span>` : ''}
                </div>`
              : ''
          }
        </div>
        <div class="ps-lc-right">
          <div class="ps-lc-amount-col">
            <div class="ps-lc-amount ${meta.amountCls}">${meta.sign}${esc(formatYuan(e.amount))}</div>
            ${statusHtml}
          </div>
          ${
            isPrincipal && rem > 0
              ? `<button type="button" class="btn btn-tonal btn-sm ps-lc-quick-btn" data-quick-settle="${esc(e.id)}" data-settle-kind="${e.kind === 'lend' ? 'collect' : 'repay'}">${e.kind === 'lend' ? '收款' : '还款'}</button>`
              : ''
          }
          <span class="ps-lc-chevron" aria-hidden="true">›</span>
        </div>
      </article>
    `;
  }

  function bindCardInteractions(containerEl, { onBeforeNavigate = null } = {}) {
    if (!containerEl) return;

    // Click card -> Entry Detail Drawer
    containerEl.querySelectorAll('[data-open-entry-detail]').forEach((el) => {
      const open = () => {
        const eid = el.getAttribute('data-open-entry-detail');
        if (eid) openEntryDetailDrawer(eid);
      };
      el.addEventListener('click', open);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      });
    });

    // Click card -> Group Payment Detail Drawer
    containerEl.querySelectorAll('[data-open-gp-detail]').forEach((el) => {
      const open = () => {
        const gpId = el.getAttribute('data-open-gp-detail');
        if (gpId) openGroupPaymentDetailDrawer(gpId);
      };
      el.addEventListener('click', open);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      });
    });

    // Quick settle button (stop propagation)
    containerEl.querySelectorAll('[data-quick-settle]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-quick-settle');
        const settleKind = btn.getAttribute('data-settle-kind');
        const entry = findEntryById(id);
        if (!entry) return;
        openEntryDrawer({
          presetPerson: entry.person,
          presetKind: settleKind,
          presetParentId: entry.id,
          presetAmountCents: Number(entry.remainingAmount ?? entry.amount),
        });
      });
    });

    // Click person name -> Contact Drawer (stop propagation)
    containerEl.querySelectorAll('[data-open-contact]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const person = btn.getAttribute('data-open-contact');
        if (person) openContactDrawer(person);
      });
    });

    // Click group pill -> filter entries by group (stop propagation)
    containerEl.querySelectorAll('[data-card-filter-group]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const gid = btn.getAttribute('data-card-filter-group') || '';
        if (!gid) return;
        if (typeof onBeforeNavigate === 'function') onBeforeNavigate();
        filterGroupId = gid;
        filterPerson = '';
        filterKind = '';
        filterQ = '';
        entriesPage = 1;
        activeTab = 'entries';
        loadOverview({ silent: true });
      });
    });
  }

  /* ==========================================================================
   * Error / Lock / Data Loading
   * ========================================================================== */
  function handleLedgerError(err, fallbackMsg = '操作失败') {
    if (err?.status === 423) {
      closeDrawer(true);
      closeModal(true);
      lockState = {
        pinConfigured: err.data?.pinConfigured !== undefined ? Boolean(err.data.pinConfigured) : true,
        unlocked: false,
        expiresAt: null,
      };
      lockError = err?.message || '往来账已自动锁定，请重新输入二级密码解锁';
      render();
      return true;
    }
    toast(err?.message || fallbackMsg, 'danger');
    return false;
  }

  async function checkLockAndLoad() {
    checkingLock = true;
    lockError = '';
    render();
    try {
      const st = await apiGet('/api/personal/ledger/lock-status');
      if (destroyed) return;
      lockState = {
        pinConfigured: Boolean(st?.pinConfigured),
        unlocked: Boolean(st?.unlocked),
        expiresAt: st?.expiresAt || null,
      };
      checkingLock = false;
      if (lockState.unlocked) {
        await loadOverview();
      } else {
        render();
      }
    } catch (err) {
      if (destroyed) return;
      checkingLock = false;
      lockError = err?.message || '无法查询往来账锁定状态';
      render();
    }
  }

  async function loadOverview({ silent = false } = {}) {
    if (!lockState.unlocked) return;
    if (!silent) {
      loadingOverview = true;
      overviewError = '';
      render();
    }
    try {
      const params = new URLSearchParams();
      if (filterQ.trim()) params.set('q', filterQ.trim());
      if (filterPerson) params.set('person', filterPerson);
      if (filterKind) params.set('kind', filterKind);
      if (filterGroupId) params.set('groupId', filterGroupId);

      const qs = params.toString();
      const [filteredRes, fullRes] = await Promise.all([
        apiGet(`/api/personal/ledger/overview${qs ? `?${qs}` : ''}`),
        qs ? apiGet('/api/personal/ledger/overview') : Promise.resolve(null),
      ]);
      if (destroyed) return;
      overview = {
        summary: filteredRes?.summary || overview.summary,
        contacts: Array.isArray(filteredRes?.contacts) ? filteredRes.contacts : [],
        entries: Array.isArray(filteredRes?.entries) ? filteredRes.entries : [],
        groups: Array.isArray(filteredRes?.groups) ? filteredRes.groups : [],
        categories: Array.isArray(filteredRes?.categories) ? filteredRes.categories : [],
      };
      allEntriesCache = Array.isArray(fullRes?.entries) ? fullRes.entries : overview.entries;
      loadingOverview = false;
      overviewError = '';
      render();
    } catch (err) {
      if (destroyed) return;
      loadingOverview = false;
      if (handleLedgerError(err, '加载往来账数据失败')) return;
      overviewError = err?.message || '加载往来账数据失败';
      render();
    }
  }

  /* ==========================================================================
   * Entry Detail Drawer (Ordinary Entry)
   * ========================================================================== */
  function openEntryDetailDrawer(entryId) {
    const entry = findEntryById(entryId);
    if (!entry) return;
    if (entry.groupPaymentId) {
      openGroupPaymentDetailDrawer(entry.groupPaymentId);
      return;
    }

    const meta = KIND_META[entry.kind] || { label: entry.kind, tone: 'neutral', amountCls: '', sign: '' };
    const isPrincipal = entry.kind === 'lend' || entry.kind === 'borrow';
    const rem = isPrincipal ? Number(entry.remainingAmount ?? entry.amount) : 0;
    const paid = isPrincipal ? Number(entry.paidAmount ?? 0) : 0;
    const pct = isPrincipal && entry.amount > 0 ? Math.min(100, Math.round((paid / entry.amount) * 100)) : 0;

    const grp = entry.groupId ? findGroupById(entry.groupId) : null;
    const parentEntry = entry.parentId ? findEntryById(entry.parentId) : null;
    const childEntries = isPrincipal
      ? allEntriesCache
          .filter((x) => x.parentId === entry.id)
          .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''))
      : [];
    const imgs = (Array.isArray(entry.images) ? entry.images : [])
      .map((u) => safeUrl(u, { allowRelative: true }))
      .filter(Boolean);

    openDrawer({
      title: `${meta.label}详情`,
      subtitle: `${entry.date || '—'} · ${entry.person} · ${entry.channel || '其他'}`,
      width: 560,
      contentHtml: `
        <div class="ps-ledger-drawer">
          <div class="ps-detail-hero">
            <div class="ps-detail-hero-top">
              <div class="ps-detail-badges">
                ${badgeHtml(meta.label, meta.tone)}
                ${entry.categoryName ? `<span class="ps-lc-tag">${esc(entry.categoryName)}</span>` : ''}
                ${isPrincipal && rem <= 0 ? badgeHtml('已结清', 'ok') : ''}
              </div>
              <button type="button" class="ps-detail-person-btn" id="btnDetailOpenContact">
                <span class="ps-person-avatar" style="width:22px;height:22px;font-size:11px;border-radius:7px;">${esc(entry.person.slice(0, 1))}</span>
                <span>${esc(entry.person)}</span>
                <span aria-hidden="true">›</span>
              </button>
            </div>

            <div class="ps-detail-amount ${meta.amountCls}">${meta.sign}${esc(formatYuan(entry.amount))}</div>

            <div class="ps-detail-meta-strip">
              <span>日期 <strong class="mono">${esc(entry.date || '—')}</strong></span>
              <span>渠道 <strong>${esc(entry.channel || '其他')}</strong></span>
              <span class="mono muted">${esc(entry.id)}</span>
            </div>

            ${
              isPrincipal
                ? `
              <div class="ps-detail-progress-box">
                <div class="ps-group-stats" style="margin-top:2px;">
                  <div>
                    <div class="ps-group-stat-k">借款本金</div>
                    <div class="ps-group-stat-v">${esc(formatYuan(entry.amount))}</div>
                  </div>
                  <div>
                    <div class="ps-group-stat-k">${entry.kind === 'lend' ? '已收回' : '已归还'} (${pct}%)</div>
                    <div class="ps-group-stat-v" style="color:var(--ok-text);">${esc(formatYuan(paid))}</div>
                  </div>
                  <div>
                    <div class="ps-group-stat-k">${entry.kind === 'lend' ? '剩余待收' : '剩余待还'}</div>
                    <div class="ps-group-stat-v" style="color:${rem > 0 ? 'var(--teal-text)' : 'var(--text-muted)'};">${esc(formatYuan(rem))}</div>
                  </div>
                </div>
                <div class="ps-progress-track" aria-label="结清进度 ${pct}%">
                  <div class="ps-progress-fill" style="width:${pct}%;"></div>
                </div>
              </div>
            `
                : ''
            }
          </div>

          ${
            grp || isPrincipal
              ? `
            <section class="ps-detail-section">
              <div class="ps-detail-sec-head">
                <h4 class="ps-detail-sec-title">所属借款分组</h4>
              </div>
              ${
                grp
                  ? (() => {
                      const gPct = grp.totalAmount > 0 ? Math.min(100, Math.round((grp.paidAmount / grp.totalAmount) * 100)) : 0;
                      const gSettled = isGroupSettled(grp);
                      return `
                        <div class="ps-detail-group-card">
                          <div class="ps-detail-group-head">
                            <div style="min-width:0;">
                              <div class="ps-detail-group-name">
                                ${GROUP_ICON_SVG}
                                <span>${esc(grp.name)}</span>
                                ${gSettled ? badgeHtml('已结清', 'ok') : ''}
                              </div>
                              <div class="ps-entry-sub">共 ${(grp.members || []).length} 笔本金 · 总本金 ${esc(formatYuan(grp.totalAmount))} · 待还 ${esc(formatYuan(grp.remainingAmount))}</div>
                            </div>
                          </div>
                          <div class="ps-progress-track">
                            <div class="ps-progress-fill" style="width:${gPct}%;"></div>
                          </div>
                          <div class="ps-detail-group-actions">
                            <button type="button" class="btn btn-primary btn-sm" id="btnDetailGroupPay" ${(grp.members || []).length === 0 ? 'disabled' : ''}>整笔组还款</button>
                            <button type="button" class="btn btn-tonal btn-sm" id="btnDetailViewGroup">查看该分组</button>
                            <button type="button" class="btn btn-ghost btn-sm" id="btnDetailFilterGroup">筛选组流水</button>
                          </div>
                        </div>
                      `;
                    })()
                  : `
                    <div class="ps-detail-empty-box">
                      <span>该笔本金暂未加入任何借款分组</span>
                      <button type="button" class="btn btn-tonal btn-sm" id="btnDetailJoinGroup">加入 / 新建分组</button>
                    </div>
                  `
              }
            </section>
          `
              : ''
          }

          ${
            isPrincipal
              ? `
            <section class="ps-detail-section">
              <div class="ps-detail-sec-head">
                <h4 class="ps-detail-sec-title">${entry.kind === 'lend' ? '关联收款记录' : '关联还款记录'} (${childEntries.length})</h4>
              </div>
              ${
                childEntries.length
                  ? `<div class="ps-detail-link-list">
                      ${childEntries
                        .map((c) => {
                          const cMeta = KIND_META[c.kind] || { label: c.kind, tone: 'neutral', amountCls: '', sign: '' };
                          const targetAttr = c.groupPaymentId
                            ? `data-detail-jump-gp="${esc(c.groupPaymentId)}"`
                            : `data-detail-jump-entry="${esc(c.id)}"`;
                          return `
                            <button type="button" class="ps-detail-link-row" ${targetAttr}>
                              <div class="ps-detail-link-left">
                                <span class="mono muted" style="font-size:11.5px;">${esc(c.date || '—')}</span>
                                ${c.groupPaymentId ? badgeHtml('组还款分摊', 'accent') : badgeHtml(cMeta.label, cMeta.tone)}
                                <span class="muted" style="font-size:11.5px;">${esc(c.channel || '其他')}</span>
                                ${c.note ? `<span class="ps-detail-link-note">${esc(c.note)}</span>` : ''}
                              </div>
                              <div class="ps-detail-link-right">
                                <span class="mono ${cMeta.amountCls}" style="font-weight:700;">${cMeta.sign}${esc(formatYuan(c.amount))}</span>
                                <span class="muted">›</span>
                              </div>
                            </button>
                          `;
                        })
                        .join('')}
                    </div>`
                  : `<div class="ps-detail-muted-note">暂无直接关联的${entry.kind === 'lend' ? '收款' : '还款'}记录</div>`
              }
            </section>
          `
              : ''
          }

          ${
            parentEntry
              ? `
            <section class="ps-detail-section">
              <div class="ps-detail-sec-head">
                <h4 class="ps-detail-sec-title">关联原始借款记录</h4>
              </div>
              <button type="button" class="ps-detail-link-row" data-detail-jump-entry="${esc(parentEntry.id)}">
                <div class="ps-detail-link-left">
                  <span class="mono muted" style="font-size:11.5px;">${esc(parentEntry.date || '—')}</span>
                  ${badgeHtml((KIND_META[parentEntry.kind] || {}).label || parentEntry.kind, (KIND_META[parentEntry.kind] || {}).tone || 'neutral')}
                  <span class="mono" style="font-weight:650;">本金 ${esc(formatYuan(parentEntry.amount))}</span>
                  ${parentEntry.note ? `<span class="ps-detail-link-note">${esc(parentEntry.note)}</span>` : ''}
                </div>
                <div class="ps-detail-link-right">
                  <span class="mono muted" style="font-size:11.5px;">${Number(parentEntry.remainingAmount ?? 0) > 0 ? `未还 ${esc(formatYuan(parentEntry.remainingAmount))}` : '已结清'}</span>
                  <span class="muted">›</span>
                </div>
              </button>
            </section>
          `
              : ''
          }

          <section class="ps-detail-section">
            <div class="ps-detail-sec-head">
              <h4 class="ps-detail-sec-title">完整备注</h4>
            </div>
            ${
              entry.note
                ? `<div class="ps-detail-note-box">${esc(entry.note)}</div>`
                : `<div class="ps-detail-muted-note">未填写备注</div>`
            }
          </section>

          <section class="ps-detail-section">
            <div class="ps-detail-sec-head">
              <h4 class="ps-detail-sec-title">凭证图片 (${imgs.length})</h4>
            </div>
            ${
              imgs.length
                ? `<div class="ps-detail-gallery cols-${Math.min(3, imgs.length)}">
                    ${imgs
                      .map(
                        (src, idx) => `
                      <button type="button" class="ps-detail-gallery-item" data-detail-img-idx="${idx}" aria-label="放大查看凭证 ${idx + 1}">
                        <img src="${esc(src)}" alt="凭证 ${idx + 1}" />
                      </button>
                    `
                      )
                      .join('')}
                  </div>`
                : `<div class="ps-detail-muted-note">暂无图片凭证</div>`
            }
          </section>

          <div class="ps-detail-footer">
            <div class="ps-detail-footer-left">
              <button type="button" class="btn btn-ghost btn-sm" style="color:var(--danger-text);" id="btnDetailDelEntry">删除</button>
            </div>
            <div class="ps-detail-footer-right">
              <button type="button" class="btn btn-tonal btn-sm" id="btnDetailEditEntry">编辑</button>
              ${
                isPrincipal && rem > 0
                  ? `<button type="button" class="btn btn-primary btn-sm" id="btnDetailQuickSettle">${entry.kind === 'lend' ? '登记收款' : '登记还款'}</button>`
                  : ''
              }
            </div>
          </div>
        </div>
      `,
      onMount(bodyEl, { close }) {
        bodyEl.querySelector('#btnDetailOpenContact')?.addEventListener('click', () => {
          openContactDrawer(entry.person);
        });

        bodyEl.querySelector('#btnDetailGroupPay')?.addEventListener('click', () => {
          if (grp) {
            openGroupPayModal(grp, {
              onSuccess: () => {
                const updated = findEntryById(entry.id);
                if (updated) openEntryDetailDrawer(updated.id);
                else close();
              },
            });
          }
        });

        bodyEl.querySelector('#btnDetailViewGroup')?.addEventListener('click', () => {
          close();
          activeTab = 'groups';
          groupFilterStatus = 'all';
          groupFilterPerson = grp?.person || '';
          render();
        });

        bodyEl.querySelector('#btnDetailFilterGroup')?.addEventListener('click', () => {
          if (!grp) return;
          close();
          filterGroupId = grp.id;
          filterPerson = '';
          filterKind = '';
          filterQ = '';
          entriesPage = 1;
          activeTab = 'entries';
          loadOverview({ silent: true });
        });

        bodyEl.querySelector('#btnDetailJoinGroup')?.addEventListener('click', () => {
          openEntryDrawer({ entry, focusGroup: true });
        });

        bodyEl.querySelectorAll('[data-detail-jump-entry]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const targetId = btn.getAttribute('data-detail-jump-entry');
            if (targetId) openEntryDetailDrawer(targetId);
          });
        });

        bodyEl.querySelectorAll('[data-detail-jump-gp]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const gpId = btn.getAttribute('data-detail-jump-gp');
            if (gpId) openGroupPaymentDetailDrawer(gpId);
          });
        });

        bodyEl.querySelectorAll('[data-detail-img-idx]').forEach((btn) => {
          btn.addEventListener('click', () => {
            openImageLightbox(entry.images || [], Number(btn.getAttribute('data-detail-img-idx')) || 0);
          });
        });

        bodyEl.querySelector('#btnDetailQuickSettle')?.addEventListener('click', () => {
          openEntryDrawer({
            presetPerson: entry.person,
            presetKind: entry.kind === 'lend' ? 'collect' : 'repay',
            presetParentId: entry.id,
            presetAmountCents: rem,
          });
        });

        bodyEl.querySelector('#btnDetailEditEntry')?.addEventListener('click', () => {
          openEntryDrawer({ entry });
        });

        bodyEl.querySelector('#btnDetailDelEntry')?.addEventListener('click', async () => {
          const ok = await confirmAction({
            title: '删除往来流水',
            message: '确定要删除这条往来流水吗？删除后联系人汇总余额及所属分组进度会即时重新计算。',
            confirmLabel: '确认删除',
            danger: true,
          });
          if (!ok) return;
          try {
            await apiDelete(`/api/personal/ledger/entries/${encodeURIComponent(entry.id)}`);
            toast('往来流水已删除', 'ok');
            close();
            await loadOverview({ silent: true });
          } catch (err) {
            handleLedgerError(err, '删除失败');
          }
        });
      },
    });
  }

  /* ==========================================================================
   * Group Payment Detail Drawer (Merged Batch Allocation)
   * ========================================================================== */
  function openGroupPaymentDetailDrawer(groupPaymentId) {
    const children = allEntriesCache.filter((e) => e.groupPaymentId === groupPaymentId);
    const { group: metaGrp, payment } = findGroupPaymentMeta(groupPaymentId);
    if (!children.length && !payment) return;

    const first = children[0] || null;
    const groupId = first?.groupId || payment?.groupId || metaGrp?.id || '';
    const grp = metaGrp || findGroupById(groupId);
    const person = payment?.person || first?.person || grp?.person || '';
    const kind = first?.kind || (grp?.direction === 'borrow' ? 'repay' : 'collect');
    const isRepay = kind === 'repay';
    const date = payment?.date || first?.date || '—';
    const channel = payment?.channel || first?.channel || '其他';
    const note = String(payment?.note || first?.note || '').trim();
    const totalAmount = payment?.amount ?? children.reduce((sum, c) => sum + Number(c.amount || 0), 0);
    const isRevoked = Boolean(payment?.revoked);

    const imageList = [];
    for (const c of children) {
      for (const rawUrl of Array.isArray(c.images) ? c.images : []) {
        if (rawUrl && !imageList.includes(rawUrl)) imageList.push(rawUrl);
      }
    }
    const validImgs = imageList.map((u) => safeUrl(u, { allowRelative: true })).filter(Boolean);

    const allocations = children
      .map((child) => {
        const parent = child.parentId ? findEntryById(child.parentId) : null;
        return { child, parent };
      })
      .sort((a, b) => (a.parent?.date || '').localeCompare(b.parent?.date || ''));

    openDrawer({
      title: '整笔组还款详情',
      subtitle: `${date} · ${person}${grp ? ` · ${grp.name}` : ''}`,
      width: 560,
      contentHtml: `
        <div class="ps-ledger-drawer">
          <div class="ps-detail-hero">
            <div class="ps-detail-hero-top">
              <div class="ps-detail-badges">
                ${badgeHtml('组还款', 'accent')}
                ${badgeHtml(isRepay ? '归还借款' : '收到还款', isRepay ? 'danger' : 'ok')}
                ${isRevoked ? badgeHtml('已撤销', 'neutral') : ''}
              </div>
              ${
                person
                  ? `<button type="button" class="ps-detail-person-btn" id="btnGpDetailOpenContact">
                      <span class="ps-person-avatar" style="width:22px;height:22px;font-size:11px;border-radius:7px;">${esc(person.slice(0, 1))}</span>
                      <span>${esc(person)}</span>
                      <span aria-hidden="true">›</span>
                    </button>`
                  : ''
              }
            </div>

            <div class="ps-detail-amount ${isRepay ? 'ps-amount-out' : 'ps-amount-in'}">${isRepay ? '-' : '+'}${esc(formatYuan(totalAmount))}</div>

            <div class="ps-detail-meta-strip">
              <span>日期 <strong class="mono">${esc(date)}</strong></span>
              <span>渠道 <strong>${esc(channel)}</strong></span>
              ${grp ? `<span>分组 <strong>${esc(grp.name)}</strong></span>` : ''}
            </div>
          </div>

          <section class="ps-detail-section">
            <div class="ps-detail-sec-head">
              <h4 class="ps-detail-sec-title">分摊明细 (${allocations.length} 笔借款 · FIFO 顺序)</h4>
            </div>
            ${
              allocations.length
                ? `<div class="ps-detail-link-list">
                    ${allocations
                      .map(({ child, parent }) => {
                        const parentRem = parent ? Number(parent.remainingAmount ?? 0) : null;
                        return `
                          <button type="button" class="ps-detail-alloc-row" ${parent ? `data-gp-jump-parent="${esc(parent.id)}"` : 'disabled'}>
                            <div class="ps-detail-alloc-main">
                              <div class="ps-detail-alloc-top">
                                <span class="mono muted" style="font-size:11.5px;">${esc(parent?.date || child.date || '—')}</span>
                                <span class="mono" style="font-size:12.5px;font-weight:600;">原借款 ${esc(parent ? formatYuan(parent.amount) : '—')}</span>
                                ${
                                  parentRem !== null
                                    ? `<span class="ps-lc-status ${parentRem <= 0 ? 'is-settled' : ''}">${parentRem <= 0 ? '已结清' : `余 ${esc(formatYuan(parentRem))}`}</span>`
                                    : ''
                                }
                              </div>
                              ${parent?.note ? `<div class="ps-detail-alloc-note">${esc(parent.note)}</div>` : ''}
                            </div>
                            <div class="ps-detail-alloc-right">
                              <div class="mono ${isRepay ? 'ps-amount-out' : 'ps-amount-in'}" style="font-weight:700;font-size:13px;">本次 ${esc(formatYuan(child.amount))}</div>
                              ${parent ? `<span class="muted">›</span>` : ''}
                            </div>
                          </button>
                        `;
                      })
                      .join('')}
                  </div>`
                : `<div class="ps-detail-muted-note">${isRevoked ? '该笔组还款已撤销，分摊子流水已回滚。' : '暂无关联分摊子流水'}</div>`
            }
          </section>

          <section class="ps-detail-section">
            <div class="ps-detail-sec-head">
              <h4 class="ps-detail-sec-title">备注</h4>
            </div>
            ${note ? `<div class="ps-detail-note-box">${esc(note)}</div>` : `<div class="ps-detail-muted-note">未填写备注</div>`}
          </section>

          ${
            validImgs.length
              ? `
            <section class="ps-detail-section">
              <div class="ps-detail-sec-head">
                <h4 class="ps-detail-sec-title">凭证图片 (${validImgs.length})</h4>
              </div>
              <div class="ps-detail-gallery cols-${Math.min(3, validImgs.length)}">
                ${validImgs
                  .map(
                    (src, idx) => `
                  <button type="button" class="ps-detail-gallery-item" data-gp-img-idx="${idx}" aria-label="放大查看凭证 ${idx + 1}">
                    <img src="${esc(src)}" alt="凭证 ${idx + 1}" />
                  </button>
                `
                  )
                  .join('')}
              </div>
            </section>
          `
              : ''
          }

          <div class="ps-detail-footer">
            <div class="ps-detail-footer-left">
              ${
                !isRevoked
                  ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--danger-text);" id="btnGpDetailRevoke">撤销整笔组还款</button>`
                  : `<span class="muted" style="font-size:12px;">该笔组还款已撤销</span>`
              }
            </div>
            <div class="ps-detail-footer-right">
              ${grp ? `<button type="button" class="btn btn-ghost btn-sm" id="btnGpDetailFilterGroup">筛选组流水</button>` : ''}
              ${grp ? `<button type="button" class="btn btn-tonal btn-sm" id="btnGpDetailViewGroup">查看该分组</button>` : ''}
            </div>
          </div>
        </div>
      `,
      onMount(bodyEl, { close }) {
        bodyEl.querySelector('#btnGpDetailOpenContact')?.addEventListener('click', () => {
          if (person) openContactDrawer(person);
        });

        bodyEl.querySelectorAll('[data-gp-jump-parent]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const pid = btn.getAttribute('data-gp-jump-parent');
            if (pid) openEntryDetailDrawer(pid);
          });
        });

        bodyEl.querySelectorAll('[data-gp-img-idx]').forEach((btn) => {
          btn.addEventListener('click', () => {
            openImageLightbox(imageList, Number(btn.getAttribute('data-gp-img-idx')) || 0);
          });
        });

        bodyEl.querySelector('#btnGpDetailViewGroup')?.addEventListener('click', () => {
          close();
          activeTab = 'groups';
          groupFilterStatus = 'all';
          groupFilterPerson = grp?.person || '';
          render();
        });

        bodyEl.querySelector('#btnGpDetailFilterGroup')?.addEventListener('click', () => {
          if (!grp) return;
          close();
          filterGroupId = grp.id;
          filterPerson = '';
          filterKind = '';
          filterQ = '';
          entriesPage = 1;
          activeTab = 'entries';
          loadOverview({ silent: true });
        });

        bodyEl.querySelector('#btnGpDetailRevoke')?.addEventListener('click', async () => {
          const ok = await confirmAction({
            title: '撤销整笔组还款',
            message: '撤销后将原子回滚本次整笔还款自动分摊生成的全部子流水，并恢复各笔借款的剩余未还余额。确定撤销吗？',
            confirmLabel: '确认撤销',
            danger: true,
          });
          if (!ok) return;
          try {
            const res = await apiPost(`/api/personal/ledger/group-payments/${encodeURIComponent(groupPaymentId)}/revoke`);
            toast(`已撤销组还款（回滚 ${res?.revokedEntriesCount ?? 0} 条子流水）`, 'ok');
            close();
            await loadOverview({ silent: true });
          } catch (err) {
            handleLedgerError(err, '撤销组还款失败');
          }
        });
      },
    });
  }

  /* ==========================================================================
   * Entry Create / Edit Drawer (with Group Selection & Inline Group Creation)
   * ========================================================================== */
  function openEntryDrawer(options = {}) {
    const editing = options.entry || null;
    const isEdit = Boolean(editing);
    const isAutoSplitChild = Boolean(editing?.groupPaymentId);

    let selectedKind = editing?.kind || options.presetKind || 'lend';
    let selectedPerson = editing?.person || options.presetPerson || '';
    let selectedCategoryId = editing?.categoryId || '';
    let selectedParentId = editing?.parentId || options.presetParentId || '';
    let selectedGroupId = editing?.groupId || options.presetGroupId || '';
    let inlineNewGroupOpen = false;
    let inlineNewGroupName = '';
    let selectedChannel = editing?.channel || '微信';
    let selectedDate = editing ? editing.date || '' : todayIsoDate();
    let amountYuanStr = editing
      ? formatYuanPlain(editing.amount)
      : options.presetAmountCents
        ? formatYuanPlain(options.presetAmountCents)
        : '';
    let noteVal = editing?.note || '';
    let images = Array.isArray(editing?.images) ? editing.images.slice() : [];
    let uploading = false;

    const contactNames = overview.contacts.map((c) => c.person);

    const getMatchingParents = (person, kind) => {
      const targetPrincipalKind = kind === 'collect' ? 'lend' : kind === 'repay' ? 'borrow' : '';
      if (!targetPrincipalKind) return [];
      const p = String(person || '').trim();
      return allEntriesCache.filter(
        (e) =>
          e.kind === targetPrincipalKind &&
          (!p || e.person === p) &&
          (e.id === selectedParentId || Number(e.remainingAmount ?? e.amount) > 0)
      );
    };

    const getMatchingGroups = (person, kind) => {
      if (kind !== 'lend' && kind !== 'borrow') return [];
      const p = String(person || '').trim();
      if (!p) return [];
      return (overview.groups || []).filter(
        (g) => g.person === p && (!g.direction || g.direction === kind)
      );
    };

    const buildGroupFieldHtml = () => {
      const isPrincipal = selectedKind === 'lend' || selectedKind === 'borrow';
      if (!isPrincipal || isAutoSplitChild) return '';
      const cleanP = selectedPerson.trim();
      const matchingGroups = getMatchingGroups(cleanP, selectedKind);
      if (selectedGroupId && !matchingGroups.some((g) => g.id === selectedGroupId)) {
        selectedGroupId = '';
      }

      return `
        <label for="psEntryGroup">
          <span>借款分组 <span class="hint">可选 · 同方向本金可合组整笔还款</span></span>
        </label>
        ${
          !cleanP
            ? `<div class="ps-field-hint-box">先填写联系人，以匹配其已有分组或顺手新建分组</div>`
            : `
              <div class="ps-group-select-row">
                <select id="psEntryGroup">
                  <option value="">不加入分组</option>
                  ${matchingGroups
                    .map(
                      (g) =>
                        `<option value="${esc(g.id)}" ${selectedGroupId === g.id ? 'selected' : ''}>${esc(g.name)}（${(g.members || []).length} 笔 · 待还 ${esc(formatYuan(g.remainingAmount))}）</option>`
                    )
                    .join('')}
                </select>
                <button type="button" class="btn ${inlineNewGroupOpen ? 'btn-ghost' : 'btn-tonal'} btn-sm" id="btnToggleInlineNewGroup">
                  ${inlineNewGroupOpen ? '取消新建' : '+ 顺手新建分组'}
                </button>
              </div>
              ${
                inlineNewGroupOpen
                  ? `<div class="ps-inline-new-group">
                      <input id="psInlineNewGroupName" type="text" maxlength="80" placeholder="输入新分组名称（例如：2026 春季周转），提交时自动创建并加入…" value="${esc(inlineNewGroupName)}" />
                    </div>`
                  : ''
              }
            `
        }
      `;
    };

    openDrawer({
      title: isEdit ? '编辑往来流水' : '记一笔往来账',
      subtitle: isEdit
        ? `流水编号 ${editing.id}${isAutoSplitChild ? ' · 组还款自动分摊子流水' : ''}`
        : '',
      width: 560,
      contentHtml: `<div id="psEntryFormHost" class="ps-ledger-drawer"></div>`,
      onMount(bodyEl, { close }) {
        const host = bodyEl.querySelector('#psEntryFormHost');

        const bindGroupFieldEvents = () => {
          host.querySelector('#psEntryGroup')?.addEventListener('change', (e) => {
            selectedGroupId = e.target.value || '';
            if (selectedGroupId && inlineNewGroupOpen) {
              inlineNewGroupOpen = false;
              inlineNewGroupName = '';
              refreshGroupField();
            }
          });
          host.querySelector('#btnToggleInlineNewGroup')?.addEventListener('click', () => {
            inlineNewGroupOpen = !inlineNewGroupOpen;
            if (inlineNewGroupOpen) {
              selectedGroupId = '';
            } else {
              inlineNewGroupName = '';
            }
            refreshGroupField();
            if (inlineNewGroupOpen) {
              host.querySelector('#psInlineNewGroupName')?.focus();
            }
          });
          host.querySelector('#psInlineNewGroupName')?.addEventListener('input', (e) => {
            inlineNewGroupName = e.target.value;
            if (inlineNewGroupName.trim() && selectedGroupId) {
              selectedGroupId = '';
              const sel = host.querySelector('#psEntryGroup');
              if (sel) sel.value = '';
            }
          });
        };

        const refreshGroupField = () => {
          const box = host.querySelector('#psEntryGroupField');
          if (!box) return;
          box.innerHTML = buildGroupFieldHtml();
          bindGroupFieldEvents();
        };

        const renderDrawerForm = () => {
          const isGift = selectedKind === 'gift_out' || selectedKind === 'gift_in';
          const isPrincipal = selectedKind === 'lend' || selectedKind === 'borrow';
          const channels = channelOptionsFor(selectedChannel);
          const matchingCats = overview.categories.filter((c) => c.baseKind === selectedKind);
          const parentCandidates = getMatchingParents(selectedPerson, selectedKind);

          host.innerHTML = `
            <form id="psLedgerEntryForm" class="ps-drawer-form">
              ${
                isAutoSplitChild
                  ? `<div class="ps-lock-error" style="background:var(--warn-dim);border-color:var(--warn-border);color:var(--warn-text);">
                      该流水由借款分组整笔还款自动分摊生成，仅支持修改日期、渠道、备注与凭证；如需变更金额请撤销该笔整笔组还款。
                    </div>`
                  : ''
              }

              <div class="field">
                <label>往来类型</label>
                <div class="ps-kind-selector">
                  ${KIND_ORDER.map(
                    (k) => `
                    <button
                      type="button"
                      class="ps-kind-option ${selectedKind === k ? 'active' : ''}"
                      data-entry-kind="${k}"
                      ${isAutoSplitChild ? 'disabled' : ''}
                    >${esc(KIND_META[k].label)}</button>
                  `
                  ).join('')}
                </div>
              </div>

              <div class="ps-form-row-2">
                <div class="field">
                  <label for="psEntryPerson">往来对象（联系人）</label>
                  <input
                    id="psEntryPerson"
                    type="text"
                    maxlength="60"
                    list="psContactDatalist"
                    placeholder="输入姓名或选择已有联系人"
                    value="${esc(selectedPerson)}"
                    ${isAutoSplitChild ? 'disabled' : 'required'}
                  />
                  <datalist id="psContactDatalist">
                    ${contactNames.map((name) => `<option value="${esc(name)}"></option>`).join('')}
                  </datalist>
                </div>

                <div class="field">
                  <label for="psEntryAmount">金额（元）</label>
                  <input
                    id="psEntryAmount"
                    type="number"
                    step="0.01"
                    min="0.01"
                    placeholder="0.00"
                    class="mono"
                    value="${esc(amountYuanStr)}"
                    ${isAutoSplitChild ? 'disabled' : 'required'}
                  />
                </div>
              </div>

              <div class="ps-form-row-2">
                <div class="field">
                  <label for="psEntryDate">日期 ${isGift ? '<span class="hint">礼金可留空默认今天</span>' : ''}</label>
                  <input id="psEntryDate" type="date" value="${esc(selectedDate)}" />
                </div>

                <div class="field">
                  <label for="psEntryChannel">支付渠道</label>
                  <select id="psEntryChannel">
                    ${channels
                      .map((ch) => `<option value="${esc(ch)}" ${selectedChannel === ch ? 'selected' : ''}>${esc(ch)}</option>`)
                      .join('')}
                  </select>
                </div>
              </div>

              ${
                isPrincipal && !isAutoSplitChild
                  ? `<div class="field" id="psEntryGroupField">${buildGroupFieldHtml()}</div>`
                  : ''
              }

              ${
                selectedKind === 'collect' || selectedKind === 'repay'
                  ? `
                <div class="field">
                  <label for="psEntryParent">关联对应借款记录 <span class="hint">可选，自动扣减该笔剩余未还</span></label>
                  <select id="psEntryParent" ${isAutoSplitChild ? 'disabled' : ''}>
                    <option value="">不指定具体某笔（计入联系人总账）</option>
                    ${parentCandidates
                      .map((p) => {
                        const rem = Number(p.remainingAmount ?? p.amount);
                        return `<option value="${esc(p.id)}" ${selectedParentId === p.id ? 'selected' : ''}>${esc(p.date)} · ${esc(p.person)} · 本金 ${esc(formatYuan(p.amount))}（未还 ${esc(formatYuan(rem))}）${p.note ? ` · ${esc(p.note.slice(0, 16))}` : ''}</option>`;
                      })
                      .join('')}
                  </select>
                </div>
              `
                  : ''
              }

              <div class="field">
                <label for="psEntryCategory">自定义分类 <span class="hint">可选 · 对应「${esc(KIND_META[selectedKind].label)}」</span></label>
                <div class="ps-cat-select-row">
                  <select id="psEntryCategory">
                    <option value="">无自定义分类</option>
                    ${matchingCats
                      .map((c) => `<option value="${esc(c.id)}" ${selectedCategoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`)
                      .join('')}
                  </select>
                  ${
                    selectedCategoryId
                      ? `<button type="button" class="btn btn-ghost btn-sm" id="btnDeleteSelectedCat" style="color:var(--danger-text);" title="删除当前自定义分类">删分类</button>`
                      : ''
                  }
                </div>
                <div class="ps-cat-inline">
                  <input id="psNewCatName" type="text" maxlength="40" placeholder="顺手新建一个「${esc(KIND_META[selectedKind].label)}」自定义类型…" />
                  <button type="button" class="btn btn-tonal btn-sm" id="btnAddNewCat">+ 新建类型</button>
                </div>
              </div>

              <div class="field">
                <label for="psEntryNote">备注 <span class="hint">可选，最多 2000 字</span></label>
                <textarea id="psEntryNote" rows="3" maxlength="2000" placeholder="记录事由、约定还款时间或人情场合…">${esc(noteVal)}</textarea>
              </div>

              <div class="field">
                <label>凭证图片 <span class="hint mono">${images.length} / ${MAX_LEDGER_IMAGES}</span></label>
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
                  <input id="psEntryImgFile" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple style="display:none;" />
                  <button type="button" class="btn btn-tonal btn-sm" id="btnEntryAddImg" ${uploading ? 'disabled' : ''}>
                    ${uploading ? '上传中…' : '+ 上传转账/收据凭证'}
                  </button>
                </div>
                ${
                  images.length
                    ? `<div class="ps-upload-thumbs">
                        ${images
                          .map((rawUrl, idx) => {
                            const src = safeUrl(rawUrl, { allowRelative: true });
                            return `
                              <div class="ps-thumb-chip">
                                <img src="${esc(src)}" alt="凭证 ${idx + 1}" data-entry-img-preview="${idx}" />
                                <button type="button" class="ps-thumb-remove" data-entry-img-remove="${idx}" aria-label="移除凭证">×</button>
                              </div>
                            `;
                          })
                          .join('')}
                      </div>`
                    : `<div class="muted" style="font-size:12px;">暂未上传图片凭证</div>`
                }
              </div>

              <div class="ps-drawer-form-foot">
                <button type="button" class="btn btn-tonal" id="btnEntryCancel">取消</button>
                <button type="submit" class="btn btn-primary" id="btnEntrySubmit" ${uploading ? 'disabled' : ''}>
                  ${isEdit ? '保存修改' : '确认记账'}
                </button>
              </div>
            </form>
          `;

          host.querySelectorAll('[data-entry-kind]').forEach((btn) => {
            btn.addEventListener('click', () => {
              if (isAutoSplitChild) return;
              const nextKind = btn.getAttribute('data-entry-kind');
              if (!nextKind || nextKind === selectedKind) return;
              selectedKind = nextKind;
              selectedCategoryId = '';
              selectedParentId = '';
              selectedGroupId = '';
              inlineNewGroupOpen = false;
              inlineNewGroupName = '';
              renderDrawerForm();
            });
          });

          host.querySelector('#psEntryPerson')?.addEventListener('input', (e) => {
            selectedPerson = e.target.value;
            if (selectedKind === 'lend' || selectedKind === 'borrow') {
              refreshGroupField();
            }
          });
          host.querySelector('#psEntryPerson')?.addEventListener('change', () => {
            if (selectedKind === 'collect' || selectedKind === 'repay') {
              renderDrawerForm();
            } else if (selectedKind === 'lend' || selectedKind === 'borrow') {
              refreshGroupField();
            }
          });
          host.querySelector('#psEntryAmount')?.addEventListener('input', (e) => {
            amountYuanStr = e.target.value;
          });
          host.querySelector('#psEntryDate')?.addEventListener('input', (e) => {
            selectedDate = e.target.value;
          });
          host.querySelector('#psEntryChannel')?.addEventListener('change', (e) => {
            selectedChannel = e.target.value;
          });
          host.querySelector('#psEntryParent')?.addEventListener('change', (e) => {
            selectedParentId = e.target.value;
          });
          host.querySelector('#psEntryCategory')?.addEventListener('change', (e) => {
            selectedCategoryId = e.target.value;
            renderDrawerForm();
          });
          host.querySelector('#psEntryNote')?.addEventListener('input', (e) => {
            noteVal = e.target.value;
          });

          bindGroupFieldEvents();

          // Create inline custom category
          host.querySelector('#btnAddNewCat')?.addEventListener('click', async () => {
            const nameInput = host.querySelector('#psNewCatName');
            const name = String(nameInput?.value || '').trim();
            if (!name) {
              toast('请输入自定义类型名称', 'warn');
              nameInput?.focus();
              return;
            }
            try {
              const res = await apiPost('/api/personal/ledger/categories', {
                name,
                baseKind: selectedKind,
              });
              if (res?.category) {
                overview.categories.push(res.category);
                selectedCategoryId = res.category.id;
                toast(`已新建自定义类型「${res.category.name}」`, 'ok');
                renderDrawerForm();
              }
            } catch (err) {
              handleLedgerError(err, '新建自定义类型失败');
            }
          });

          // Delete selected custom category
          host.querySelector('#btnDeleteSelectedCat')?.addEventListener('click', async () => {
            if (!selectedCategoryId) return;
            const cat = overview.categories.find((c) => c.id === selectedCategoryId);
            const ok = await confirmAction({
              title: '删除自定义类型',
              message: `确认删除自定义类型「${cat?.name || ''}」吗？已有流水的金额与基础类型不会受影响。`,
              confirmLabel: '删除',
              danger: true,
            });
            if (!ok) return;
            try {
              await apiDelete(`/api/personal/ledger/categories/${encodeURIComponent(selectedCategoryId)}`);
              overview.categories = overview.categories.filter((c) => c.id !== selectedCategoryId);
              selectedCategoryId = '';
              toast('已删除自定义类型', 'ok');
              renderDrawerForm();
            } catch (err) {
              handleLedgerError(err, '删除自定义类型失败');
            }
          });

          // Image upload
          const imgFileInput = host.querySelector('#psEntryImgFile');
          host.querySelector('#btnEntryAddImg')?.addEventListener('click', () => {
            if (uploading) return;
            if (images.length >= MAX_LEDGER_IMAGES) {
              toast(`单笔流水最多附带 ${MAX_LEDGER_IMAGES} 张凭证图片`, 'warn');
              return;
            }
            imgFileInput?.click();
          });

          imgFileInput?.addEventListener('change', async () => {
            const picked = Array.from(imgFileInput.files || []).slice(0, MAX_LEDGER_IMAGES - images.length);
            imgFileInput.value = '';
            if (!picked.length) return;
            uploading = true;
            renderDrawerForm();
            for (const f of picked) {
              try {
                const url = await uploadPersonalImage(f, 'ledger');
                images.push(url);
              } catch (err) {
                if (handleLedgerError(err, '上传凭证失败')) return;
              }
            }
            uploading = false;
            renderDrawerForm();
          });

          host.querySelectorAll('[data-entry-img-remove]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const idx = Number(btn.getAttribute('data-entry-img-remove'));
              if (Number.isInteger(idx) && idx >= 0) {
                images.splice(idx, 1);
                renderDrawerForm();
              }
            });
          });

          host.querySelectorAll('[data-entry-img-preview]').forEach((img) => {
            img.addEventListener('click', () => {
              openImageLightbox(images, Number(img.getAttribute('data-entry-img-preview')) || 0);
            });
          });

          host.querySelector('#btnEntryCancel')?.addEventListener('click', close);

          host.querySelector('#psLedgerEntryForm')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (uploading) return;
            const submitBtn = host.querySelector('#btnEntrySubmit');

            let payload;
            let cleanPerson = '';
            let wantNewGroupName = '';

            if (isAutoSplitChild) {
              payload = {
                date: selectedDate || editing.date,
                channel: selectedChannel,
                note: noteVal.trim(),
                categoryId: selectedCategoryId,
                images,
              };
            } else {
              cleanPerson = selectedPerson.trim();
              if (!cleanPerson) {
                toast('请填写往来对象姓名', 'warn');
                host.querySelector('#psEntryPerson')?.focus();
                return;
              }
              const cents = parseYuanToCents(amountYuanStr);
              if (cents === null) {
                toast('请输入有效正数金额（最多两位小数）', 'warn');
                host.querySelector('#psEntryAmount')?.focus();
                return;
              }
              const isPrincipalNow = selectedKind === 'lend' || selectedKind === 'borrow';
              wantNewGroupName = isPrincipalNow && inlineNewGroupOpen ? inlineNewGroupName.trim() : '';
              if (isPrincipalNow && inlineNewGroupOpen && !wantNewGroupName) {
                toast('请输入新建分组名称，或点「取消新建」', 'warn');
                host.querySelector('#psInlineNewGroupName')?.focus();
                return;
              }
              payload = {
                person: cleanPerson,
                kind: selectedKind,
                amount: cents,
                date: selectedDate || '',
                channel: selectedChannel,
                categoryId: selectedCategoryId,
                parentId: selectedKind === 'collect' || selectedKind === 'repay' ? selectedParentId : '',
                groupId: isPrincipalNow && !wantNewGroupName ? selectedGroupId : '',
                note: noteVal.trim(),
                images,
              };
            }

            if (submitBtn) {
              submitBtn.disabled = true;
              submitBtn.textContent = '提交中…';
            }
            try {
              let savedEntryId = editing?.id || '';
              if (isEdit) {
                const res = await apiPut(`/api/personal/ledger/entries/${encodeURIComponent(editing.id)}`, payload);
                savedEntryId = res?.entry?.id || editing.id;
              } else {
                const res = await apiPost('/api/personal/ledger/entries', payload);
                savedEntryId = res?.entry?.id || '';
              }

              if (wantNewGroupName && savedEntryId) {
                try {
                  await apiPost('/api/personal/ledger/groups', {
                    person: cleanPerson,
                    name: wantNewGroupName,
                    note: '',
                    memberIds: [savedEntryId],
                  });
                  toast(
                    isEdit
                      ? `往来流水已更新，并新建分组「${wantNewGroupName}」`
                      : `往来账已记录，并新建分组「${wantNewGroupName}」`,
                    'ok'
                  );
                } catch (grpErr) {
                  if (handleLedgerError(grpErr, `流水已保存，但新建分组失败：${grpErr?.message || ''}`)) return;
                }
              } else {
                toast(isEdit ? '往来流水已更新' : '往来账已记录', 'ok');
              }

              close();
              await loadOverview({ silent: true });
            } catch (err) {
              if (handleLedgerError(err, isEdit ? '保存修改失败' : '记账失败')) return;
              if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = isEdit ? '保存修改' : '确认记账';
              }
            }
          });
        };

        renderDrawerForm();
        if (options.focusGroup) {
          setTimeout(() => {
            const grpEl = host.querySelector('#psEntryGroup') || host.querySelector('#btnToggleInlineNewGroup');
            grpEl?.focus();
            grpEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }, 60);
        }
      },
    });
  }

  /* ==========================================================================
   * Contact Detail Drawer (with Contact's Groups + Merged Timeline Cards)
   * ========================================================================== */
  function openContactDrawer(personName) {
    const contact = overview.contacts.find((c) => c.person === personName);
    if (!contact) return;

    const personEntries = allEntriesCache.filter((e) => e.person === personName);
    const contactTimeline = buildTimelineItems(personEntries);
    const contactGroups = (overview.groups || [])
      .filter((g) => g.person === personName)
      .slice()
      .sort((a, b) => {
        const aUnsettled = !isGroupSettled(a) ? 1 : 0;
        const bUnsettled = !isGroupSettled(b) ? 1 : 0;
        return bUnsettled - aUnsettled || Number(b.remainingAmount || 0) - Number(a.remainingAmount || 0);
      });

    openDrawer({
      title: contact.person,
      subtitle: `共 ${contact.entryCount} 笔往来 · ${contactGroups.length} 个借款分组 · 最近日期 ${contact.lastDate || '—'}`,
      width: 620,
      contentHtml: `
        <div class="ps-ledger-drawer">
          <div class="ps-contact-summary-4">
            <div class="ps-contact-mini-kpi">
              <div class="ps-group-stat-k">待收余额（借出 - 已收）</div>
              <div class="ps-group-stat-v" style="color:var(--teal-text);">${esc(formatYuan(contact.receivable))}</div>
              <div class="ps-entry-sub">借出 ${esc(formatYuan(contact.lent))} · 已收 ${esc(formatYuan(contact.collected))}</div>
            </div>
            <div class="ps-contact-mini-kpi">
              <div class="ps-group-stat-k">待还余额（借入 - 已还）</div>
              <div class="ps-group-stat-v" style="color:${contact.payable > 0 ? 'var(--warn-text)' : 'var(--text-primary)'};">${esc(formatYuan(contact.payable))}</div>
              <div class="ps-entry-sub">借入 ${esc(formatYuan(contact.borrowed))} · 已还 ${esc(formatYuan(contact.repaid))}</div>
            </div>
            <div class="ps-contact-mini-kpi">
              <div class="ps-group-stat-k">累计送礼</div>
              <div class="ps-group-stat-v" style="color:var(--indigo-text);">${esc(formatYuan(contact.giftOut))}</div>
            </div>
            <div class="ps-contact-mini-kpi">
              <div class="ps-group-stat-k">累计收礼</div>
              <div class="ps-group-stat-v" style="color:var(--ok-text);">${esc(formatYuan(contact.giftIn))}</div>
            </div>
          </div>

          <div class="ps-contact-actions-bar">
            ${
              contact.receivable > 0
                ? `<button type="button" class="btn btn-primary btn-sm" id="btnContactQuickCollect">+ 登记收款 (${esc(formatYuan(contact.receivable))})</button>`
                : ''
            }
            ${
              contact.payable > 0
                ? `<button type="button" class="btn btn-primary btn-sm" id="btnContactQuickRepay">+ 登记还款 (${esc(formatYuan(contact.payable))})</button>`
                : ''
            }
            <button type="button" class="btn btn-tonal btn-sm" id="btnContactAddEntry">+ 再记一笔</button>
            <button type="button" class="btn btn-tonal btn-sm" id="btnContactNewGroup">+ 新建分组</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btnContactFilterFlow">在流水中筛选 ›</button>
          </div>

          <section class="ps-contact-groups-sec">
            <div class="ps-detail-sec-head">
              <h4 class="ps-detail-sec-title">TA 的借款分组 (${contactGroups.length})</h4>
            </div>
            ${
              contactGroups.length
                ? `<div class="ps-contact-groups-list">
                    ${contactGroups
                      .map((g) => {
                        const pct = g.totalAmount > 0 ? Math.min(100, Math.round((g.paidAmount / g.totalAmount) * 100)) : 0;
                        const settled = isGroupSettled(g);
                        const dirLabel = g.direction === 'borrow' ? '借入还款组' : g.direction === 'lend' ? '借出收款组' : '空分组';
                        const dirTone = g.direction === 'borrow' ? 'warn' : g.direction === 'lend' ? 'teal' : 'neutral';
                        const membersCount = (g.members || []).length;
                        return `
                          <div class="ps-contact-group-item">
                            <div class="ps-contact-group-head">
                              <div class="ps-contact-group-title">
                                ${GROUP_ICON_SVG}
                                <span>${esc(g.name)}</span>
                                ${badgeHtml(dirLabel, dirTone)}
                                ${settled ? badgeHtml('已结清', 'ok') : ''}
                              </div>
                              <div class="ps-row-actions">
                                <button type="button" class="btn btn-primary btn-sm" data-cd-grp-pay="${esc(g.id)}" ${membersCount === 0 ? 'disabled' : ''}>整笔组还款</button>
                                <button type="button" class="btn btn-ghost btn-sm" data-cd-grp-view="${esc(g.id)}">查看组</button>
                              </div>
                            </div>
                            <div class="ps-progress-track">
                              <div class="ps-progress-fill" style="width:${pct}%;"></div>
                            </div>
                            <div class="ps-contact-group-meta mono">
                              <span>本金 ${esc(formatYuan(g.totalAmount))}</span>
                              <span style="color:var(--ok-text);">已还 ${esc(formatYuan(g.paidAmount))} (${pct}%)</span>
                              <span style="color:${g.remainingAmount > 0 ? 'var(--teal-text)' : 'var(--text-muted)'};">待还 ${esc(formatYuan(g.remainingAmount))}</span>
                            </div>
                          </div>
                        `;
                      })
                      .join('')}
                  </div>`
                : `<div class="ps-detail-empty-box">
                    <span>暂无与 ${esc(contact.person)} 关联的借款分组</span>
                    <button type="button" class="btn btn-ghost btn-sm" id="btnContactEmptyNewGroup">+ 建一个分组</button>
                  </div>`
            }
          </section>

          <section class="ps-detail-section">
            <div class="ps-detail-sec-head">
              <h4 class="ps-detail-sec-title">往来记录 (${contactTimeline.length} 条)</h4>
            </div>
            <div class="ps-contact-timeline" id="psContactTimelineList">
              ${
                contactTimeline.length
                  ? contactTimeline.map((item) => renderTimelineCardHtml(item, { hidePerson: true, compact: true })).join('')
                  : emptyStateHtml({ title: '暂无往来记录' })
              }
            </div>
          </section>
        </div>
      `,
      onMount(bodyEl, { close }) {
        bodyEl.querySelector('#btnContactQuickCollect')?.addEventListener('click', () => {
          openEntryDrawer({
            presetPerson: contact.person,
            presetKind: 'collect',
            presetAmountCents: contact.receivable,
          });
        });
        bodyEl.querySelector('#btnContactQuickRepay')?.addEventListener('click', () => {
          openEntryDrawer({
            presetPerson: contact.person,
            presetKind: 'repay',
            presetAmountCents: contact.payable,
          });
        });
        bodyEl.querySelector('#btnContactAddEntry')?.addEventListener('click', () => {
          openEntryDrawer({ presetPerson: contact.person });
        });
        const openNewGroupForContact = () => {
          openGroupDrawer(null, { presetPerson: contact.person });
        };
        bodyEl.querySelector('#btnContactNewGroup')?.addEventListener('click', openNewGroupForContact);
        bodyEl.querySelector('#btnContactEmptyNewGroup')?.addEventListener('click', openNewGroupForContact);

        bodyEl.querySelector('#btnContactFilterFlow')?.addEventListener('click', () => {
          close();
          activeTab = 'entries';
          filterPerson = contact.person;
          filterGroupId = '';
          entriesPage = 1;
          loadOverview();
        });

        bodyEl.querySelectorAll('[data-cd-grp-pay]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const grp = findGroupById(btn.getAttribute('data-cd-grp-pay'));
            if (grp) {
              openGroupPayModal(grp, {
                onSuccess: () => openContactDrawer(contact.person),
              });
            }
          });
        });

        bodyEl.querySelectorAll('[data-cd-grp-view]').forEach((btn) => {
          btn.addEventListener('click', () => {
            close();
            activeTab = 'groups';
            groupFilterStatus = 'all';
            groupFilterPerson = contact.person;
            render();
          });
        });

        bindCardInteractions(bodyEl.querySelector('#psContactTimelineList'), {
          onBeforeNavigate: close,
        });
      },
    });
  }

  /* ==========================================================================
   * Group Create / Edit Drawer
   * ========================================================================== */
  function openGroupDrawer(editingGroup = null, options = {}) {
    const isEdit = Boolean(editingGroup);
    const principalEntries = allEntriesCache.filter((e) => e.kind === 'lend' || e.kind === 'borrow');
    const personSet = new Set(principalEntries.map((e) => e.person));
    if (options.presetPerson) personSet.add(options.presetPerson);
    if (editingGroup?.person) personSet.add(editingGroup.person);
    const eligiblePersons = Array.from(personSet);

    let groupPerson = editingGroup?.person || options.presetPerson || eligiblePersons[0] || '';
    let groupName = editingGroup?.name || '';
    let groupNote = editingGroup?.note || '';
    let selectedMemberIds = new Set(Array.isArray(editingGroup?.memberIds) ? editingGroup.memberIds : []);

    openDrawer({
      title: isEdit ? '编辑借款分组' : '新建借款分组',
      width: 560,
      contentHtml: `<div id="psGroupFormHost" class="ps-ledger-drawer"></div>`,
      onMount(bodyEl, { close }) {
        const host = bodyEl.querySelector('#psGroupFormHost');

        const renderGroupForm = () => {
          const candidates = principalEntries.filter((e) => e.person === groupPerson);
          let lockedDir = '';
          for (const id of selectedMemberIds) {
            const found = candidates.find((c) => c.id === id);
            if (found) {
              lockedDir = found.kind;
              break;
            }
          }
          const selectedTotal = candidates
            .filter((c) => selectedMemberIds.has(c.id))
            .reduce((sum, c) => sum + c.amount, 0);

          host.innerHTML = `
            <form id="psGroupForm" class="ps-drawer-form">
              <div class="field">
                <label for="psGrpPerson">联系人</label>
                ${
                  eligiblePersons.length
                    ? `<select id="psGrpPerson">
                        ${eligiblePersons
                          .map((p) => `<option value="${esc(p)}" ${groupPerson === p ? 'selected' : ''}>${esc(p)}</option>`)
                          .join('')}
                      </select>`
                    : `<input id="psGrpPerson" type="text" maxlength="60" placeholder="输入联系人姓名" value="${esc(groupPerson)}" required />`
                }
              </div>

              <div class="field">
                <label for="psGrpName">分组名称</label>
                <input id="psGrpName" type="text" maxlength="80" placeholder="例如：2026 春季周转批次" value="${esc(groupName)}" required />
              </div>

              <div class="field">
                <label for="psGrpNote">分组备注 <span class="hint">可选</span></label>
                <textarea id="psGrpNote" rows="2" maxlength="1000" placeholder="说明合并催收/还款计划…">${esc(groupNote)}</textarea>
              </div>

              <div class="field">
                <label>选择本金成员流水 <span class="hint mono">已选 ${selectedMemberIds.size} 笔 · 合计 ${esc(formatYuan(selectedTotal))}</span></label>
                ${
                  candidates.length
                    ? `<div class="ps-member-picker">
                        ${candidates
                          .map((e) => {
                            const checked = selectedMemberIds.has(e.id);
                            const disabled = Boolean(lockedDir && lockedDir !== e.kind && !checked);
                            const meta = KIND_META[e.kind] || { label: e.kind, tone: 'neutral' };
                            const rem = Number(e.remainingAmount ?? e.amount);
                            const curGrp = e.groupId && e.groupId !== editingGroup?.id ? findGroupById(e.groupId) : null;
                            return `
                              <label class="ps-member-opt ${disabled ? 'is-disabled' : ''}">
                                <input type="checkbox" data-grp-member="${esc(e.id)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
                                <div style="flex:1;min-width:0;">
                                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                    <span class="mono muted" style="font-size:11px;">${esc(e.date)}</span>
                                    ${badgeHtml(meta.label, meta.tone)}
                                    <strong class="mono">${esc(formatYuan(e.amount))}</strong>
                                    <span class="muted" style="font-size:11px;">未还 ${esc(formatYuan(rem))}</span>
                                    ${curGrp ? `<span class="ps-lc-tag" title="当前位于分组：${esc(curGrp.name)}">现属 ${esc(curGrp.name)}</span>` : ''}
                                  </div>
                                  ${e.note ? `<div class="muted" style="font-size:11px;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(e.note)}</div>` : ''}
                                </div>
                              </label>
                            `;
                          })
                          .join('')}
                      </div>`
                    : `<div class="ps-field-hint-box">
                        该联系人暂无「借出」或「借入」本金流水，可先创建空分组，后续在记账时直接归入该组。
                      </div>`
                }
              </div>

              <div class="ps-drawer-form-foot">
                <button type="button" class="btn btn-tonal" id="btnGrpCancel">取消</button>
                <button type="submit" class="btn btn-primary" id="btnGrpSubmit">${isEdit ? '保存分组' : '创建分组'}</button>
              </div>
            </form>
          `;

          host.querySelector('#psGrpPerson')?.addEventListener('change', (e) => {
            groupPerson = e.target.value;
            selectedMemberIds = new Set();
            renderGroupForm();
          });
          host.querySelector('#psGrpName')?.addEventListener('input', (e) => {
            groupName = e.target.value;
          });
          host.querySelector('#psGrpNote')?.addEventListener('input', (e) => {
            groupNote = e.target.value;
          });
          host.querySelectorAll('[data-grp-member]').forEach((cb) => {
            cb.addEventListener('change', () => {
              const id = cb.getAttribute('data-grp-member');
              if (cb.checked) selectedMemberIds.add(id);
              else selectedMemberIds.delete(id);
              renderGroupForm();
            });
          });
          host.querySelector('#btnGrpCancel')?.addEventListener('click', close);

          host.querySelector('#psGroupForm')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const cleanPerson = groupPerson.trim();
            const cleanName = groupName.trim();
            if (!cleanPerson || !cleanName) {
              toast('请填写联系人与分组名称', 'warn');
              return;
            }
            const btn = host.querySelector('#btnGrpSubmit');
            if (btn) {
              btn.disabled = true;
              btn.textContent = '提交中…';
            }
            try {
              const payload = {
                person: cleanPerson,
                name: cleanName,
                note: groupNote.trim(),
                memberIds: Array.from(selectedMemberIds),
              };
              if (isEdit) {
                await apiPut(`/api/personal/ledger/groups/${encodeURIComponent(editingGroup.id)}`, payload);
                toast('借款分组已更新', 'ok');
              } else {
                await apiPost('/api/personal/ledger/groups', payload);
                toast('借款分组已创建', 'ok');
              }
              close();
              await loadOverview({ silent: true });
            } catch (err) {
              if (handleLedgerError(err, '保存借款分组失败')) return;
              if (btn) {
                btn.disabled = false;
                btn.textContent = isEdit ? '保存分组' : '创建分组';
              }
            }
          });
        };

        renderGroupForm();
      },
    });
  }

  /* ==========================================================================
   * Group Payment Modal (with OVERPAY Confirmation Flow)
   * ========================================================================== */
  function openGroupPayModal(group, options = {}) {
    if (!group) return;
    const isBorrowGroup = group.direction === 'borrow';
    const actionLabel = isBorrowGroup ? '整笔归还借款' : '整笔登记收款';

    openModal({
      title: actionLabel,
      subtitle: `${group.name} · ${group.person} · 当前剩余 ${formatYuan(group.remainingAmount)}`,
      width: 480,
      contentHtml: `
        <form id="psGroupPayForm" class="ps-ledger-modal ps-drawer-form">
          <div class="field">
            <label for="psGpAmount">
              <span>还款金额（元）</span>
              ${
                group.remainingAmount > 0
                  ? `<button type="button" class="btn btn-ghost btn-sm" id="btnGpFillRemain" style="height:22px;padding:0 7px;font-size:11px;">填满剩余 ${esc(formatYuan(group.remainingAmount))}</button>`
                  : ''
              }
            </label>
            <input id="psGpAmount" type="number" step="0.01" min="0.01" class="mono" placeholder="0.00" value="${esc(group.remainingAmount > 0 ? formatYuanPlain(group.remainingAmount) : '')}" required />
          </div>

          <div class="ps-form-row-2">
            <div class="field">
              <label for="psGpDate">日期</label>
              <input id="psGpDate" type="date" value="${esc(todayIsoDate())}" required />
            </div>
            <div class="field">
              <label for="psGpChannel">渠道</label>
              <select id="psGpChannel">
                ${DEFAULT_CHANNELS.map((ch) => `<option value="${esc(ch)}" ${ch === '微信' ? 'selected' : ''}>${esc(ch)}</option>`).join('')}
              </select>
            </div>
          </div>

          <div class="field">
            <label for="psGpNote">备注 <span class="hint">按日期 FIFO 自动分摊到组内各笔</span></label>
            <input id="psGpNote" type="text" maxlength="2000" placeholder="例如：整笔转账结清" />
          </div>

          <div class="ps-drawer-form-foot" style="border-top:0;padding-top:4px;">
            <button type="button" class="btn btn-tonal" id="btnGpCancel">取消</button>
            <button type="submit" class="btn btn-primary" id="btnGpSubmit">确认提交</button>
          </div>
        </form>
      `,
      onMount(bodyEl, { close }) {
        const amountEl = bodyEl.querySelector('#psGpAmount');
        bodyEl.querySelector('#btnGpFillRemain')?.addEventListener('click', () => {
          if (amountEl) amountEl.value = formatYuanPlain(group.remainingAmount);
        });
        bodyEl.querySelector('#btnGpCancel')?.addEventListener('click', close);

        const finishSuccess = async () => {
          await loadOverview({ silent: true });
          if (typeof options.onSuccess === 'function') {
            options.onSuccess();
          }
        };

        const submitPay = async (payload) => {
          const btn = bodyEl.querySelector('#btnGpSubmit');
          if (btn) {
            btn.disabled = true;
            btn.textContent = '分摊处理中…';
          }
          try {
            const res = await apiPost(`/api/personal/ledger/groups/${encodeURIComponent(group.id)}/pay`, payload);
            const splitCount = Array.isArray(res?.entries) ? res.entries.length : 1;
            toast(`组还款已入账，自动分摊生成 ${splitCount} 条子流水`, 'ok');
            close();
            await finishSuccess();
          } catch (err) {
            if (err?.status === 400 && err?.data?.code === 'OVERPAY' && !payload.allowOverpay) {
              const rem = Number(err.data.remainingAmount || 0);
              const over = Number(err.data.overpayAmount || 0);
              const allow = await confirmAction({
                title: '还款金额超过分组剩余余额',
                message: `分组当前剩余未还 ${formatYuan(rem)}，本次填写 ${formatYuan(payload.amount)}，超出 ${formatYuan(over)}。是否允许超额还款并继续提交？`,
                confirmLabel: '允许超额并继续',
                danger: false,
              });
              if (allow) {
                try {
                  const res2 = await apiPost(`/api/personal/ledger/groups/${encodeURIComponent(group.id)}/pay`, {
                    ...payload,
                    allowOverpay: true,
                  });
                  const splitCount = Array.isArray(res2?.entries) ? res2.entries.length : 1;
                  toast(`超额组还款已入账，分摊生成 ${splitCount} 条子流水`, 'ok');
                  await finishSuccess();
                } catch (err2) {
                  handleLedgerError(err2, '提交超额组还款失败');
                }
              }
              return;
            }
            if (handleLedgerError(err, '提交组还款失败')) return;
            if (btn) {
              btn.disabled = false;
              btn.textContent = '确认提交';
            }
          }
        };

        bodyEl.querySelector('#psGroupPayForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const cents = parseYuanToCents(amountEl?.value);
          if (cents === null) {
            toast('请输入有效的还款金额（正数，最多两位小数）', 'warn');
            amountEl?.focus();
            return;
          }
          const payload = {
            amount: cents,
            date: bodyEl.querySelector('#psGpDate')?.value || todayIsoDate(),
            channel: bodyEl.querySelector('#psGpChannel')?.value || '其他',
            note: bodyEl.querySelector('#psGpNote')?.value.trim() || '',
          };
          await submitPay(payload);
        });

        setTimeout(() => amountEl?.focus(), 40);
      },
    });
  }

  /* ==========================================================================
   * Change Secondary PIN Modal (Owned 100% by Personal Ledger Plugin)
   * ========================================================================== */
  function openChangePinModal() {
    const isConfigured = Boolean(lockState.pinConfigured);
    openModal({
      title: isConfigured ? '修改往来账二级密码' : '设置往来账二级密码',
      subtitle: '4–20 位非空白字符，修改后其他设备的往来账会话将自动重新锁定',
      width: 440,
      contentHtml: `
        <form id="psChangePinForm" style="display:flex;flex-direction:column;gap:12px;">
          ${
            isConfigured
              ? `
            <div class="field">
              <label for="psChangePinCurrent">原二级密码</label>
              <input id="psChangePinCurrent" type="password" required autocomplete="current-password" placeholder="输入当前二级密码" />
            </div>
          `
              : ''
          }
          <div class="field">
            <label for="psChangePinNew">${isConfigured ? '新二级密码' : '二级密码'} <span class="hint mono">4–20 位非空白</span></label>
            <input id="psChangePinNew" type="password" required minlength="4" maxlength="20" autocomplete="new-password" placeholder="输入新二级密码" />
          </div>
          <div class="field">
            <label for="psChangePinConfirm">确认新二级密码</label>
            <input id="psChangePinConfirm" type="password" required minlength="4" maxlength="20" autocomplete="new-password" placeholder="再次输入确认" />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;">
            <button type="button" class="btn btn-ghost btn-sm" id="btnCancelChangePin">取消</button>
            <button type="submit" class="btn btn-primary btn-sm" id="btnSubmitChangePin">${isConfigured ? '更新二级密码' : '设置二级密码'}</button>
          </div>
        </form>
      `,
      onMount(bodyEl, { close }) {
        bodyEl.querySelector('#btnCancelChangePin')?.addEventListener('click', close);
        const firstInput = bodyEl.querySelector(isConfigured ? '#psChangePinCurrent' : '#psChangePinNew');
        setTimeout(() => firstInput?.focus(), 40);

        bodyEl.querySelector('#psChangePinForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const currentPin = bodyEl.querySelector('#psChangePinCurrent')?.value || '';
          const newPin = bodyEl.querySelector('#psChangePinNew')?.value || '';
          const confirmPin = bodyEl.querySelector('#psChangePinConfirm')?.value || '';

          if (isConfigured && !currentPin) {
            toast('请输入原二级密码', 'warn');
            bodyEl.querySelector('#psChangePinCurrent')?.focus();
            return;
          }
          if (!validatePinInput(newPin)) {
            toast('二级密码须为 4–20 位非空白字符', 'warn');
            bodyEl.querySelector('#psChangePinNew')?.focus();
            return;
          }
          if (newPin !== confirmPin) {
            toast('两次输入的二级密码不一致', 'warn');
            bodyEl.querySelector('#psChangePinConfirm')?.focus();
            return;
          }

          const btn = bodyEl.querySelector('#btnSubmitChangePin');
          if (btn) {
            btn.disabled = true;
            btn.textContent = '提交中…';
          }
          try {
            const payload = isConfigured ? { currentPin, pin: newPin } : { pin: newPin };
            const res = await apiPost('/api/personal/ledger/pin', payload);
            if (destroyed) return;
            lockState = {
              pinConfigured: true,
              unlocked: res?.unlocked !== false,
              expiresAt: res?.expiresAt || lockState.expiresAt,
            };
            close();
            toast(isConfigured ? '往来账二级密码已更新，其他设备会话已自动锁定' : '往来账二级密码已设置并自动解锁', 'ok');
            render();
          } catch (err) {
            if (destroyed) return;
            if (handleLedgerError(err, '更新往来账二级密码失败')) return;
            if (btn) {
              btn.disabled = false;
              btn.textContent = isConfigured ? '更新二级密码' : '设置二级密码';
            }
          }
        });
      },
    });
  }

  /* ==========================================================================
   * Render Lock / Setup Screens
   * ========================================================================== */
  function renderLockView() {
    if (checkingLock) {
      hostEl.innerHTML = `
        <div class="ps-lock-stage">
          <div class="ps-lock-card" style="text-align:center;">
            <div class="muted" style="font-size:13px;">正在检查往来账安全锁状态…</div>
          </div>
        </div>
      `;
      return;
    }

    if (!lockState.pinConfigured) {
      hostEl.innerHTML = `
        <div class="ps-lock-stage">
          <section class="ps-lock-card" aria-label="设置往来账二级密码">
            <div class="ps-lock-badge">${SHIELD_ICON_SVG}</div>
            <div>
              <h2 class="ps-lock-title">设置往来账二级密码</h2>
              <p class="ps-lock-desc">往来账包含个人借贷与人情资金记录，独立于登录密码保护。请设置 4–20 位不含空白字符的二级密码，设置后自动解锁 15 分钟。</p>
            </div>
            ${lockError ? `<div class="ps-lock-error">${esc(lockError)}</div>` : ''}
            <form class="ps-lock-form" id="psSetupPinForm">
              <div class="field">
                <label for="psSetupPin1">设置二级密码 <span class="hint mono">4–20 位非空白</span></label>
                <input id="psSetupPin1" type="password" minlength="4" maxlength="20" autocomplete="new-password" placeholder="输入简短易记的二级密码" required />
              </div>
              <div class="field">
                <label for="psSetupPin2">确认二级密码</label>
                <input id="psSetupPin2" type="password" minlength="4" maxlength="20" autocomplete="new-password" placeholder="再次输入确认" required />
              </div>
              <button type="submit" class="btn btn-primary btn-lg" id="btnSetupPinSubmit" ${lockSubmitting ? 'disabled' : ''}>
                ${lockSubmitting ? '设置中…' : '设置并进入往来账'}
              </button>
            </form>
            <div class="ps-lock-hint">
              <span>进入往来账后，可随时点击顶部「🔐 修改二级密码」进行更新</span>
            </div>
          </section>
        </div>
      `;

      const pin1 = hostEl.querySelector('#psSetupPin1');
      pin1?.focus();

      hostEl.querySelector('#psSetupPinForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (lockSubmitting) return;
        const p1 = hostEl.querySelector('#psSetupPin1')?.value || '';
        const p2 = hostEl.querySelector('#psSetupPin2')?.value || '';
        if (!validatePinInput(p1)) {
          lockError = '二级密码须为 4–20 位且不能包含空白字符';
          renderLockView();
          return;
        }
        if (p1 !== p2) {
          lockError = '两次输入的二级密码不一致';
          renderLockView();
          return;
        }
        lockSubmitting = true;
        lockError = '';
        renderLockView();
        try {
          const res = await apiPost('/api/personal/ledger/pin', { pin: p1 });
          lockState = {
            pinConfigured: true,
            unlocked: Boolean(res?.unlocked),
            expiresAt: res?.expiresAt || null,
          };
          toast('二级密码已设置并解锁往来账', 'ok');
          await loadOverview();
        } catch (err) {
          lockSubmitting = false;
          lockError = err?.message || '设置二级密码失败';
          if (!destroyed) renderLockView();
        } finally {
          lockSubmitting = false;
        }
      });
      return;
    }

    hostEl.innerHTML = `
      <div class="ps-lock-stage">
        <section class="ps-lock-card" aria-label="解锁往来账">
          <div class="ps-lock-badge">${LOCK_ICON_SVG}</div>
          <div>
            <h2 class="ps-lock-title">往来账已锁定</h2>
            <p class="ps-lock-desc">请输入二级密码解锁查看人情与借贷数据。解锁后 <strong>15 分钟内免重复输入</strong>，支持随时手动重新锁定。</p>
          </div>
          ${lockError ? `<div class="ps-lock-error">${esc(lockError)}</div>` : ''}
          <form class="ps-lock-form" id="psUnlockPinForm">
            <div class="field">
              <label for="psUnlockPinInput">二级密码</label>
              <input id="psUnlockPinInput" type="password" autocomplete="current-password" placeholder="输入二级密码后按 Enter 解锁" required />
            </div>
            <button type="submit" class="btn btn-primary btn-lg" id="btnUnlockPinSubmit" ${lockSubmitting ? 'disabled' : ''}>
              ${lockSubmitting ? '验证中…' : '解锁进入'}
            </button>
          </form>
        </section>
      </div>
    `;

    const unlockInput = hostEl.querySelector('#psUnlockPinInput');
    unlockInput?.focus();

    hostEl.querySelector('#psUnlockPinForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (lockSubmitting) return;
      const pin = unlockInput?.value || '';
      if (!pin) {
        lockError = '请输入二级密码';
        renderLockView();
        return;
      }
      lockSubmitting = true;
      lockError = '';
      renderLockView();
      try {
        const res = await apiPost('/api/personal/ledger/unlock', { pin });
        lockState = {
          pinConfigured: true,
          unlocked: Boolean(res?.unlocked),
          expiresAt: res?.expiresAt || null,
        };
        toast('往来账已解锁', 'ok');
        await loadOverview();
      } catch (err) {
        lockSubmitting = false;
        if (err?.status === 429) {
          const sec = Number(err.data?.retryAfterSec || 0);
          lockError = sec > 0 ? `${err.message}（约 ${Math.ceil(sec / 60)} 分钟后可重试）` : err.message;
        } else if (err?.status === 403 && err.data?.remainingAttempts !== undefined) {
          lockError = `${err.message}，还可尝试 ${err.data.remainingAttempts} 次`;
        } else {
          lockError = err?.message || '解锁失败';
        }
        if (!destroyed) renderLockView();
      } finally {
        lockSubmitting = false;
      }
    });
  }

  /* ==========================================================================
   * Render Unlocked Desktop Workbench Tabs
   * ========================================================================== */
  function renderEntriesTabHtml(timelineItems, pInfo) {
    const activeGroup = filterGroupId ? findGroupById(filterGroupId) : null;
    const hasFilter = Boolean(filterQ.trim() || filterPerson || filterKind || filterGroupId);
    const groupOptions = (overview.groups || []).filter(
      (g) => !filterPerson || g.person === filterPerson || g.id === filterGroupId
    );
    const pageItems = timelineItems.slice(pInfo.offset, pInfo.offset + pInfo.size);

    return `
      <div class="ps-filter-bar">
        <div class="ps-search-box ps-filter-search">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input id="psLedgerSearch" type="text" placeholder="搜索联系人、备注、渠道…" value="${esc(filterQ)}" autocomplete="off" />
          ${filterQ ? `<button type="button" class="ps-search-clear" id="btnClearLedgerQ" aria-label="清空">×</button>` : ''}
        </div>

        <select id="psLedgerPersonFilter" class="ps-filter-select" aria-label="按联系人筛选">
          <option value="">全部联系人 (${overview.contacts.length})</option>
          ${overview.contacts
            .map((c) => `<option value="${esc(c.person)}" ${filterPerson === c.person ? 'selected' : ''}>${esc(c.person)} (${c.entryCount})</option>`)
            .join('')}
        </select>

        <select id="psLedgerGroupFilter" class="ps-filter-select ps-filter-select-group" aria-label="按借款分组筛选">
          <option value="">全部分组 (${groupOptions.length})</option>
          ${groupOptions
            .map((g) => `<option value="${esc(g.id)}" ${filterGroupId === g.id ? 'selected' : ''}>${esc(g.name)} · ${esc(g.person)}</option>`)
            .join('')}
        </select>

        <div class="ps-kind-pills" role="tablist" aria-label="按往来类型筛选">
          <button type="button" class="ps-kind-pill ${filterKind === '' ? 'active' : ''}" data-filter-kind="">全部</button>
          ${KIND_ORDER.map(
            (k) => `<button type="button" class="ps-kind-pill ${filterKind === k ? 'active' : ''}" data-filter-kind="${k}">${esc(KIND_META[k].label)}</button>`
          ).join('')}
        </div>

        ${
          hasFilter
            ? `<button type="button" class="btn btn-ghost btn-sm" id="btnResetLedgerFilters">重置筛选</button>`
            : ''
        }
      </div>

      ${
        activeGroup
          ? `<div class="ps-filter-banner">
              <span>
                当前分组：<strong>${esc(activeGroup.name)}</strong>（${esc(activeGroup.person)} · 本金 ${esc(formatYuan(activeGroup.totalAmount))} · 待还 ${esc(formatYuan(activeGroup.remainingAmount))}）
              </span>
              <div style="display:inline-flex;align-items:center;gap:6px;">
                ${
                  (activeGroup.members || []).length > 0 && activeGroup.remainingAmount > 0
                    ? `<button type="button" class="btn btn-primary btn-sm" id="btnBannerGroupPay">整笔组还款</button>`
                    : ''
                }
                <button type="button" class="btn btn-ghost btn-sm" id="btnClearGroupFilter">清除分组筛选</button>
              </div>
            </div>`
          : ''
      }

      ${
        pageItems.length
          ? `
            <div class="ps-ledger-stream-stage">
              ${renderTimelineYearGroupsHtml(pageItems)}
              <div class="ps-ledger-pager" id="psLedgerPagerHost">
                ${pagerHtml(pInfo, '往来流水分页')}
              </div>
            </div>
          `
          : emptyStateHtml({
              title: hasFilter ? '没有匹配的往来流水' : '还没有任何往来流水',
              desc: hasFilter ? '尝试放宽搜索条件或重置筛选。' : '点击右上角「+ 记一笔」开始记录借贷与人情往来。',
              actionHtml: hasFilter
                ? `<button type="button" class="btn btn-tonal btn-sm" id="btnEmptyResetLedger">重置筛选</button>`
                : `<button type="button" class="btn btn-primary btn-sm" id="btnEmptyAddEntry">+ 记第一笔</button>`,
            })
      }
    `;
  }

  function renderContactsTabHtml() {
    const q = contactSearch.trim().toLowerCase();
    const list = q
      ? overview.contacts.filter((c) => c.person.toLowerCase().includes(q))
      : overview.contacts;

    return `
      <div class="ps-filter-bar" style="justify-content:space-between;">
        <div class="ps-search-box ps-filter-search">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input id="psContactSearch" type="text" placeholder="按联系人姓名筛选…" value="${esc(contactSearch)}" autocomplete="off" />
          ${contactSearch ? `<button type="button" class="ps-search-clear" id="btnClearContactSearch" aria-label="清空">×</button>` : ''}
        </div>
      </div>

      ${
        list.length
          ? `<div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>联系人</th>
                    <th style="text-align:right;">借出 / 已收</th>
                    <th style="text-align:right;">待收余额</th>
                    <th style="text-align:right;">借入 / 已还</th>
                    <th style="text-align:right;">待还余额</th>
                    <th style="text-align:right;">送礼 / 收礼</th>
                    <th style="text-align:center;">笔数</th>
                    <th>最近日期</th>
                    <th style="text-align:right;">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${list
                    .map(
                      (c) => `
                    <tr class="ps-contact-row" data-contact-row="${esc(c.person)}">
                      <td>
                        <div class="ps-person-chip">
                          <span class="ps-person-avatar">${esc(c.person.slice(0, 1))}</span>
                          <span>${esc(c.person)}</span>
                        </div>
                      </td>
                      <td style="text-align:right;font-size:12px;" class="mono muted">
                        ${esc(formatYuan(c.lent))} / ${esc(formatYuan(c.collected))}
                      </td>
                      <td style="text-align:right;">
                        <span class="ps-amount-cell ${c.receivable > 0 ? 'ps-amount-lend' : 'muted'}">${esc(formatYuan(c.receivable))}</span>
                      </td>
                      <td style="text-align:right;font-size:12px;" class="mono muted">
                        ${esc(formatYuan(c.borrowed))} / ${esc(formatYuan(c.repaid))}
                      </td>
                      <td style="text-align:right;">
                        <span class="ps-amount-cell ${c.payable > 0 ? 'ps-amount-borrow' : 'muted'}">${esc(formatYuan(c.payable))}</span>
                      </td>
                      <td style="text-align:right;font-size:12px;" class="mono muted">
                        ${esc(formatYuan(c.giftOut))} / ${esc(formatYuan(c.giftIn))}
                      </td>
                      <td style="text-align:center;" class="mono">${c.entryCount}</td>
                      <td class="mono muted" style="font-size:12px;white-space:nowrap;">${esc(c.lastDate || '—')}</td>
                      <td style="text-align:right;">
                        <div class="ps-row-actions">
                          <button type="button" class="btn btn-tonal btn-sm" data-contact-add="${esc(c.person)}">记一笔</button>
                          <button type="button" class="btn btn-ghost btn-sm" data-open-contact="${esc(c.person)}">详情 ›</button>
                        </div>
                      </td>
                    </tr>
                  `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
          : emptyStateHtml({
              title: q ? '没有匹配的联系人' : '暂无往来联系人',
              desc: q ? '尝试修改搜索词。' : '记下第一笔往来流水后将自动聚合生成联系人汇总。',
            })
      }
    `;
  }

  function renderGroupsTabHtml() {
    const allGroups = overview.groups || [];
    const groupPersons = Array.from(new Set(allGroups.map((g) => g.person)));
    const personScoped = groupFilterPerson
      ? allGroups.filter((g) => g.person === groupFilterPerson)
      : allGroups;

    const settledCount = personScoped.filter((g) => isGroupSettled(g)).length;
    const unsettledCount = personScoped.length - settledCount;

    const groups = personScoped.filter((g) => {
      const settled = isGroupSettled(g);
      if (groupFilterStatus === 'settled') return settled;
      if (groupFilterStatus === 'unsettled') return !settled;
      return true;
    });

    const hasGroupFilter = Boolean(groupFilterStatus !== 'all' || groupFilterPerson);

    return `
      <div class="ps-groups-toolbar">
        <div class="ps-groups-toolbar-left">
          <div class="ps-kind-pills" role="tablist" aria-label="按结清状态筛选分组">
            <button type="button" class="ps-kind-pill ${groupFilterStatus === 'all' ? 'active' : ''}" data-grp-status-filter="all">全部 (${personScoped.length})</button>
            <button type="button" class="ps-kind-pill ${groupFilterStatus === 'unsettled' ? 'active' : ''}" data-grp-status-filter="unsettled">未结清 (${unsettledCount})</button>
            <button type="button" class="ps-kind-pill ${groupFilterStatus === 'settled' ? 'active' : ''}" data-grp-status-filter="settled">已结清 (${settledCount})</button>
          </div>

          <select id="psGroupPersonFilter" class="ps-filter-select" aria-label="按联系人筛选分组">
            <option value="">全部联系人 (${groupPersons.length})</option>
            ${groupPersons
              .map((p) => `<option value="${esc(p)}" ${groupFilterPerson === p ? 'selected' : ''}>${esc(p)}</option>`)
              .join('')}
          </select>

          ${
            hasGroupFilter
              ? `<button type="button" class="btn btn-ghost btn-sm" id="btnResetGroupFilters">重置</button>`
              : ''
          }
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btnNewLedgerGroup">+ 新建借款分组</button>
      </div>

      ${
        groups.length
          ? `<div class="ps-groups-grid" id="psGroupsGrid">
              ${groups
                .map((g) => {
                  const pct = g.totalAmount > 0 ? Math.min(100, Math.round((g.paidAmount / g.totalAmount) * 100)) : 0;
                  const settled = isGroupSettled(g);
                  const dirLabel = g.direction === 'borrow' ? '借入还款组' : g.direction === 'lend' ? '借出收款组' : '空分组';
                  const dirTone = g.direction === 'borrow' ? 'warn' : g.direction === 'lend' ? 'teal' : 'neutral';
                  const members = Array.isArray(g.members) ? g.members : [];
                  const payments = Array.isArray(g.payments) ? g.payments : [];

                  return `
                    <article class="ps-group-card">
                      <div class="ps-group-head">
                        <div style="min-width:0;">
                          <h3 class="ps-group-title">
                            <span>${esc(g.name)}</span>
                            ${badgeHtml(g.person, 'neutral')}
                            ${badgeHtml(dirLabel, dirTone)}
                            ${settled ? badgeHtml('已结清', 'ok') : ''}
                          </h3>
                          ${g.note ? `<div class="muted" style="font-size:12px;margin-top:3px;">${esc(g.note)}</div>` : ''}
                        </div>
                        <div class="ps-group-head-actions">
                          <button type="button" class="btn btn-primary btn-sm" data-grp-pay="${esc(g.id)}" ${members.length === 0 ? 'disabled' : ''}>整笔组还款</button>
                          <button type="button" class="btn btn-tonal btn-sm" data-grp-add-entry="${esc(g.id)}">+ 给此组记一笔</button>
                          <button type="button" class="btn btn-ghost btn-sm" data-grp-edit="${esc(g.id)}">编辑</button>
                          <button type="button" class="btn btn-ghost btn-sm" style="color:var(--danger-text);" data-grp-del="${esc(g.id)}">删除</button>
                        </div>
                      </div>

                      <div class="ps-group-stats">
                        <div>
                          <div class="ps-group-stat-k">总借款本金</div>
                          <div class="ps-group-stat-v">${esc(formatYuan(g.totalAmount))}</div>
                        </div>
                        <div>
                          <div class="ps-group-stat-k">已还 / 已收 (${pct}%)</div>
                          <div class="ps-group-stat-v" style="color:var(--ok-text);">${esc(formatYuan(g.paidAmount))}</div>
                        </div>
                        <div>
                          <div class="ps-group-stat-k">剩余未还</div>
                          <div class="ps-group-stat-v" style="color:${g.remainingAmount > 0 ? 'var(--teal-text)' : 'var(--text-muted)'};">${esc(formatYuan(g.remainingAmount))}</div>
                        </div>
                      </div>

                      <div class="ps-progress-track" aria-label="还款进度 ${pct}%">
                        <div class="ps-progress-fill" style="width:${pct}%;"></div>
                      </div>

                      <div class="ps-group-subblock">
                        <div style="display:flex;align-items:center;justify-content:space-between;">
                          <span class="ps-group-subblock-title">组内本金成员 (${members.length} 笔)</span>
                          <button type="button" class="btn btn-ghost btn-sm" style="height:22px;padding:0 7px;font-size:11px;" data-grp-view-flow="${esc(g.id)}">在流水中查看 ›</button>
                        </div>
                        ${
                          members.length
                            ? `<div class="ps-group-item-list">
                                ${members
                                  .map(
                                    (m) => `
                                  <div class="ps-group-item-row is-clickable" data-open-entry-detail="${esc(m.id)}" role="button" tabindex="0" title="点击查看流水详情">
                                    <div style="min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                                      <span class="mono muted" style="font-size:11px;">${esc(m.date)}</span>
                                      <span style="margin-left:6px;font-weight:600;" class="mono">${esc(formatYuan(m.amount))}</span>
                                      <span class="muted" style="margin-left:6px;font-size:11px;">${esc(m.channel || '')}${m.note ? ` · ${esc(m.note)}` : ''}</span>
                                    </div>
                                    <span class="mono" style="font-size:11.5px;color:${m.remainingAmount > 0 ? 'var(--warn-text)' : 'var(--ok-text)'};white-space:nowrap;">
                                      ${m.remainingAmount > 0 ? `未还 ${esc(formatYuan(m.remainingAmount))}` : '已清'}
                                    </span>
                                  </div>
                                `
                                  )
                                  .join('')}
                              </div>`
                            : `<div class="muted" style="font-size:12px;">暂无成员流水，点击「+ 给此组记一笔」或「编辑」添加</div>`
                        }
                      </div>

                      <div class="ps-group-subblock">
                        <span class="ps-group-subblock-title">历史组还款记录 (${payments.length})</span>
                        ${
                          payments.length
                            ? `<div class="ps-group-item-list">
                                ${payments
                                  .map(
                                    (p) => `
                                  <div class="ps-group-item-row ${p.revoked ? 'is-revoked' : 'is-clickable'}" ${p.revoked ? '' : `data-open-gp-detail="${esc(p.id)}" role="button" tabindex="0"`}>
                                    <div style="min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                                      <span class="mono muted" style="font-size:11px;">${esc(p.date)}</span>
                                      <span class="mono" style="margin-left:6px;font-weight:700;color:var(--ok-text);">${esc(formatYuan(p.amount))}</span>
                                      <span class="muted" style="margin-left:6px;font-size:11px;">${esc(p.channel || '其他')}${p.note ? ` · ${esc(p.note)}` : ''}</span>
                                    </div>
                                    ${
                                      p.revoked
                                        ? `<span class="badge badge-neutral" style="font-size:10px;">已撤销</span>`
                                        : `<button type="button" class="btn btn-ghost btn-sm" style="height:24px;padding:0 8px;font-size:11px;color:var(--danger-text);" data-revoke-payment="${esc(p.id)}">撤销</button>`
                                    }
                                  </div>
                                `
                                  )
                                  .join('')}
                              </div>`
                            : `<div class="muted" style="font-size:12px;">尚未发起整笔组还款</div>`
                        }
                      </div>
                    </article>
                  `;
                })
                .join('')}
            </div>`
          : emptyStateHtml({
              title: hasGroupFilter ? '没有符合条件的借款分组' : '还没有借款分组',
              desc: hasGroupFilter
                ? '尝试切换结清状态或联系人筛选条件。'
                : '如果对同一人有多笔零散借款，可新建借款分组统一跟踪进度与整笔还款分摊。',
              actionHtml: hasGroupFilter
                ? `<button type="button" class="btn btn-tonal btn-sm" id="btnEmptyResetGroups">重置筛选</button>`
                : `<button type="button" class="btn btn-primary btn-sm" id="btnEmptyNewGroup">+ 新建借款分组</button>`,
            })
      }
    `;
  }

  function render() {
    if (destroyed) return;
    if (checkingLock || !lockState.unlocked) {
      renderLockView();
      return;
    }

    const s = overview.summary || {};
    const timelineItems = buildTimelineItems(overview.entries);
    const pInfo = pageInfo(timelineItems.length, entriesPage, entriesPageSize);
    entriesPage = pInfo.page;

    const activeFocusId = document.activeElement?.id || '';
    const selStart =
      activeFocusId === 'psLedgerSearch' || activeFocusId === 'psContactSearch'
        ? document.activeElement.selectionStart
        : null;
    const selEnd =
      activeFocusId === 'psLedgerSearch' || activeFocusId === 'psContactSearch'
        ? document.activeElement.selectionEnd
        : null;

    hostEl.innerHTML = `
      <div class="ps-ledger-wrap">
        <!-- Top Action Bar -->
        <div class="ps-ledger-topbar">
          <div class="ps-ledger-topbar-left">
            <span class="badge badge-ok">已解锁</span>
            ${lockState.expiresAt ? `<span class="muted mono" style="font-size:11.5px;">${esc(formatUnlockRemaining(lockState.expiresAt))}</span>` : ''}
          </div>
          <div class="ps-ledger-topbar-actions">
            <button type="button" class="btn btn-primary btn-sm" id="btnLedgerNewEntry">+ 记一笔</button>
            <button type="button" class="btn btn-tonal btn-sm" id="btnLedgerExportCsv">导出 CSV</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btnLedgerChangePin">🔐 修改二级密码</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btnLedgerLockNow">🔒 立即锁定</button>
          </div>
        </div>

        <!-- 4 Core KPI Summary Cards -->
        <section class="ps-kpi-grid" aria-label="往来账汇总指标">
          <div class="ps-kpi-card tone-receivable">
            <div class="ps-kpi-label">净应收</div>
            <div class="ps-kpi-value">${esc(formatYuan(s.netReceivable))}</div>
            <div class="ps-kpi-sub">累计借出 ${esc(formatYuan(s.totalLent))} · 已收回 ${esc(formatYuan(s.totalCollected))}</div>
          </div>
          <div class="ps-kpi-card tone-payable">
            <div class="ps-kpi-label">净应付</div>
            <div class="ps-kpi-value ${Number(s.netPayable || 0) > 0 ? 'has-debt' : ''}">${esc(formatYuan(s.netPayable))}</div>
            <div class="ps-kpi-sub">累计借入 ${esc(formatYuan(s.totalBorrowed))} · 已归还 ${esc(formatYuan(s.totalRepaid))}</div>
          </div>
          <div class="ps-kpi-card tone-gift">
            <div class="ps-kpi-label">累计送礼</div>
            <div class="ps-kpi-value">${esc(formatYuan(s.totalGiftOut))}</div>
            <div class="ps-kpi-sub">累计收礼 ${esc(formatYuan(s.totalGiftIn))}</div>
          </div>
          <div class="ps-kpi-card tone-contacts">
            <div class="ps-kpi-label">往来联系人</div>
            <div class="ps-kpi-value">${Number(s.contactCount || 0)} <span style="font-size:13px;font-weight:500;color:var(--text-muted);">人</span></div>
            <div class="ps-kpi-sub">累计流水 ${Number(s.entryCount || 0)} 笔 · 分组 ${(overview.groups || []).length} 个</div>
          </div>
        </section>

        <!-- Main Tabbed Workbench Panel -->
        <section class="bento-card ps-ledger-panel">
          <div class="ps-ledger-tabs-bar">
            <div class="ios-segmented" role="tablist" aria-label="往来账视图切换">
              <button type="button" class="ios-seg-btn ${activeTab === 'entries' ? 'active' : ''}" data-ledger-tab="entries">时间线流水 (${timelineItems.length})</button>
              <button type="button" class="ios-seg-btn ${activeTab === 'contacts' ? 'active' : ''}" data-ledger-tab="contacts">联系人汇总 (${overview.contacts.length})</button>
              <button type="button" class="ios-seg-btn ${activeTab === 'groups' ? 'active' : ''}" data-ledger-tab="groups">借款分组 (${overview.groups.length})</button>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="btnLedgerRefresh">刷新数据</button>
          </div>

          ${
            loadingOverview
              ? renderViewLoadingStageHtml({
                  title: '正在加载往来账',
                  subtitle: '核对账目明细与统计汇总…',
                  layout: 'table',
                  tone: 'amber',
                  compact: true,
                })
              : overviewError
                ? emptyStateHtml({
                    title: '加载往来账失败',
                    desc: overviewError,
                    actionHtml: `<button type="button" class="btn btn-primary btn-sm" id="btnRetryLedgerOverview">重试</button>`,
                  })
                : activeTab === 'entries'
                  ? renderEntriesTabHtml(timelineItems, pInfo)
                  : activeTab === 'contacts'
                    ? renderContactsTabHtml()
                    : renderGroupsTabHtml()
          }
        </section>
      </div>
    `;

    if (activeFocusId === 'psLedgerSearch' || activeFocusId === 'psContactSearch') {
      const el = hostEl.querySelector(`#${activeFocusId}`);
      if (el) {
        el.focus({ preventScroll: true });
        if (typeof selStart === 'number' && typeof selEnd === 'number') {
          try {
            el.setSelectionRange(selStart, selEnd);
          } catch {
            // ignore
          }
        }
      }
    }

    bindWorkbenchEvents(pInfo);
  }

  function bindWorkbenchEvents(pInfo) {
    // Top actions
    hostEl.querySelector('#btnLedgerNewEntry')?.addEventListener('click', () => openEntryDrawer());
    hostEl.querySelector('#btnEmptyAddEntry')?.addEventListener('click', () => openEntryDrawer());
    hostEl.querySelector('#btnLedgerRefresh')?.addEventListener('click', () => loadOverview());
    hostEl.querySelector('#btnRetryLedgerOverview')?.addEventListener('click', () => loadOverview());

    hostEl.querySelector('#btnLedgerExportCsv')?.addEventListener('click', async () => {
      try {
        await downloadAuthedFile('/api/personal/ledger/export?format=csv', 'personal-ledger.csv');
        toast('已导出往来账 CSV 表格', 'ok');
      } catch (err) {
        handleLedgerError(err, '导出 CSV 失败');
      }
    });

    hostEl.querySelector('#btnLedgerChangePin')?.addEventListener('click', () => {
      openChangePinModal();
    });

    hostEl.querySelector('#btnLedgerLockNow')?.addEventListener('click', async () => {
      try {
        await apiPost('/api/personal/ledger/lock');
      } catch {
        // still lock locally
      }
      closeDrawer(true);
      closeModal(true);
      lockState = { pinConfigured: true, unlocked: false, expiresAt: null };
      lockError = '';
      toast('往来账已锁定', 'info');
      render();
    });

    // Tab switching
    hostEl.querySelectorAll('[data-ledger-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-ledger-tab');
        if (!next || next === activeTab) return;
        activeTab = next;
        render();
      });
    });

    // Entries tab filters (reset page to 1 on any filter change)
    const searchEl = hostEl.querySelector('#psLedgerSearch');
    searchEl?.addEventListener('input', () => {
      filterQ = searchEl.value;
      entriesPage = 1;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadOverview({ silent: true }), 260);
    });

    hostEl.querySelector('#btnClearLedgerQ')?.addEventListener('click', () => {
      filterQ = '';
      entriesPage = 1;
      loadOverview({ silent: true });
    });

    hostEl.querySelector('#psLedgerPersonFilter')?.addEventListener('change', (e) => {
      filterPerson = e.target.value || '';
      if (filterPerson && filterGroupId) {
        const grp = findGroupById(filterGroupId);
        if (grp && grp.person !== filterPerson) {
          filterGroupId = '';
        }
      }
      entriesPage = 1;
      loadOverview({ silent: true });
    });

    hostEl.querySelector('#psLedgerGroupFilter')?.addEventListener('change', (e) => {
      filterGroupId = e.target.value || '';
      entriesPage = 1;
      loadOverview({ silent: true });
    });

    hostEl.querySelectorAll('[data-filter-kind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        filterKind = btn.getAttribute('data-filter-kind') || '';
        entriesPage = 1;
        loadOverview({ silent: true });
      });
    });

    const resetFilters = () => {
      filterQ = '';
      filterPerson = '';
      filterKind = '';
      filterGroupId = '';
      entriesPage = 1;
      loadOverview({ silent: true });
    };
    hostEl.querySelector('#btnResetLedgerFilters')?.addEventListener('click', resetFilters);
    hostEl.querySelector('#btnEmptyResetLedger')?.addEventListener('click', resetFilters);
    hostEl.querySelector('#btnClearGroupFilter')?.addEventListener('click', () => {
      filterGroupId = '';
      entriesPage = 1;
      loadOverview({ silent: true });
    });
    hostEl.querySelector('#btnBannerGroupPay')?.addEventListener('click', () => {
      const activeGroup = findGroupById(filterGroupId);
      if (activeGroup) openGroupPayModal(activeGroup);
    });

    // Entries stream card clicks & pagination
    bindCardInteractions(hostEl.querySelector('#psLedgerStreamList'));

    const pagerHost = hostEl.querySelector('#psLedgerPagerHost');
    if (pagerHost && pInfo) {
      bindPager(pagerHost, pInfo, (nextPage, nextSize) => {
        entriesPage = nextPage;
        entriesPageSize = nextSize;
        render();
        hostEl.querySelector('#psLedgerStreamList')?.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }

    // Contact interactions
    const cSearch = hostEl.querySelector('#psContactSearch');
    cSearch?.addEventListener('input', () => {
      contactSearch = cSearch.value;
      render();
    });
    hostEl.querySelector('#btnClearContactSearch')?.addEventListener('click', () => {
      contactSearch = '';
      render();
    });

    hostEl.querySelectorAll('[data-open-contact]').forEach((el) => {
      if (el.closest('#psLedgerStreamList')) return; // already bound
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        openContactDrawer(el.getAttribute('data-open-contact'));
      });
    });

    hostEl.querySelectorAll('[data-contact-row]').forEach((row) => {
      row.addEventListener('click', () => {
        openContactDrawer(row.getAttribute('data-contact-row'));
      });
    });

    hostEl.querySelectorAll('[data-contact-add]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openEntryDrawer({ presetPerson: btn.getAttribute('data-contact-add') });
      });
    });

    // Groups tab filters & actions
    hostEl.querySelectorAll('[data-grp-status-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        groupFilterStatus = btn.getAttribute('data-grp-status-filter') || 'all';
        render();
      });
    });

    hostEl.querySelector('#psGroupPersonFilter')?.addEventListener('change', (e) => {
      groupFilterPerson = e.target.value || '';
      render();
    });

    const resetGroupFilters = () => {
      groupFilterStatus = 'all';
      groupFilterPerson = '';
      render();
    };
    hostEl.querySelector('#btnResetGroupFilters')?.addEventListener('click', resetGroupFilters);
    hostEl.querySelector('#btnEmptyResetGroups')?.addEventListener('click', resetGroupFilters);

    hostEl.querySelector('#btnNewLedgerGroup')?.addEventListener('click', () => openGroupDrawer(null));
    hostEl.querySelector('#btnEmptyNewGroup')?.addEventListener('click', () => openGroupDrawer(null));

    hostEl.querySelectorAll('[data-grp-pay]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const grp = findGroupById(btn.getAttribute('data-grp-pay'));
        if (grp) openGroupPayModal(grp);
      });
    });

    hostEl.querySelectorAll('[data-grp-add-entry]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const grp = findGroupById(btn.getAttribute('data-grp-add-entry'));
        if (!grp) return;
        openEntryDrawer({
          presetPerson: grp.person,
          presetKind: grp.direction || 'lend',
          presetGroupId: grp.id,
        });
      });
    });

    hostEl.querySelectorAll('[data-grp-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const grp = findGroupById(btn.getAttribute('data-grp-edit'));
        if (grp) openGroupDrawer(grp);
      });
    });

    hostEl.querySelectorAll('[data-grp-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-grp-del');
        const grp = findGroupById(id);
        const ok = await confirmAction({
          title: '删除借款分组',
          message: `确认删除借款分组「${grp?.name || ''}」吗？组内原始借款流水会保留，仅解除分组关联。`,
          confirmLabel: '确认删除',
          danger: true,
        });
        if (!ok) return;
        try {
          await apiDelete(`/api/personal/ledger/groups/${encodeURIComponent(id)}`);
          if (filterGroupId === id) filterGroupId = '';
          toast('借款分组已删除', 'ok');
          await loadOverview({ silent: true });
        } catch (err) {
          handleLedgerError(err, '删除分组失败');
        }
      });
    });

    hostEl.querySelectorAll('[data-grp-view-flow]').forEach((btn) => {
      btn.addEventListener('click', () => {
        filterGroupId = btn.getAttribute('data-grp-view-flow') || '';
        filterPerson = '';
        filterKind = '';
        filterQ = '';
        entriesPage = 1;
        activeTab = 'entries';
        loadOverview();
      });
    });

    hostEl.querySelectorAll('[data-revoke-payment]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const pid = btn.getAttribute('data-revoke-payment');
        const ok = await confirmAction({
          title: '撤销整笔组还款',
          message: '撤销后将原子回滚本次整笔还款自动分摊生成的全部子流水，并恢复各笔借款的剩余未还余额。确定撤销吗？',
          confirmLabel: '确认撤销',
          danger: true,
        });
        if (!ok) return;
        try {
          const res = await apiPost(`/api/personal/ledger/group-payments/${encodeURIComponent(pid)}/revoke`);
          toast(`已撤销组还款（回滚 ${res?.revokedEntriesCount ?? 0} 条子流水）`, 'ok');
          await loadOverview({ silent: true });
        } catch (err) {
          handleLedgerError(err, '撤销组还款失败');
        }
      });
    });

    // Clickable member rows & payment rows inside Groups tab
    bindCardInteractions(hostEl.querySelector('#psGroupsGrid'));
  }

  await checkLockAndLoad();

  return () => {
    destroyed = true;
    clearTimeout(searchTimer);
  };
}
