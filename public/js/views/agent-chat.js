/**
 * HomeNet Hub — Agent 聊天室 (直连 12 号主机 DSH 多角色协同工作台)
 * - 位于左侧导航「首页」下第一个模块
 * - 复用 DSH 已有全部角色（含群管家 chief & 自动审核员 reviewer/EGM）
 * - 支持群管家未@自动分配、连续回复静默直通、后台自动画线+一键撤销、
 *   同角色多子代理并发、飞书式消息引用回复、OpenBot 风格耗时/上下文/工具/审批/EGM 展示
 */

import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from '../api.js?v=20261205v9';
import { closeDrawer, closeModal, confirmAction, esc, fmtRelative, openDrawer, openModal, safeUrl, toast } from '../components.js?v=20261205v9';
import { ASSISTANT_ROOM_ID, isAssistantRoom, isDmRoom, isSubagentRoom, isSpawnedChannel } from '../state.js?v=20261206v51';
import { renderGenUiBlocksHtml, bindGenUiInteractions } from '../gen-ui.js?v=20261205v9';
import { mountAssistantBrainPane, mountProactiveSettingsSection, mountRoleMemoryPanel } from '../kuro-proactive-ui.js?v=20261206v54';

export function renderHashLabel(text, { tone = '', prefix = '#', extraCls = '' } = {}) {
  const clean = String(text || '').replace(/^#\s*/, '').trim();
  if (!clean) return '';
  const toneCls = tone ? ` is-${tone}` : '';
  return `<span class="ac-hash-label${toneCls}${extraCls ? ` ${extraCls}` : ''}"><span class="ac-hash-sym">${esc(prefix)}</span><span class="ac-hash-txt">${esc(clean)}</span></span>`;
}

const AC_ICONS = Object.freeze({
  paperclip: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`,
  sparkles: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>`,
  atSign: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></svg>`,
  users: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
  send: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>`,
  bot: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></svg>`,
  zap: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg>`,
  cpu: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/></svg>`,
  wrench: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>`,
  layers: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/></svg>`,
  activity: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/></svg>`,
  package: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>`,
  pencil: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>`,
  pin: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`,
  archive: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>`,
  trash: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`,
  plus: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg>`,
  fileText: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>`,
  minimize: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="m14 10 7-7"/><path d="m3 21 7-7"/></svg>`,
  server: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/></svg>`,
  globe: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>`,
  eye: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>`,
  image: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>`,
  code: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`,
  settings: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  clock: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
  home: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>`,
  key: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>`,
  rocket: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/></svg>`,
  shield: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
  lock: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
  copy: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`,
  check: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`,
  reply: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>`,
  gitBranch: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>`,
  arrowLeft: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>`,
  externalLink: `<svg class="ac-ico" width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg>`,
  stopSquare: `<svg class="ac-ico" width="12.5" height="12.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>`,
  alert: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`,
  play: `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 3 20 12 6 21 6 3"/></svg>`,
  pause: `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="4" height="16" x="6" y="4"/><rect width="4" height="16" x="14" y="4"/></svg>`,
  history: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>`,
  refresh: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>`,
  messageSquare: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
  sliders: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/></svg>`,
  download: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>`,
  panelRight: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/></svg>`,
  panelLeft: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/></svg>`,
  search: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>`,
  check: `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5 9.8 17.5 19.5 7"/></svg>`,
  hardDrive: `<svg class="ac-ico" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" x2="2" y1="12" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" x2="6.01" y1="16" y2="16"/><line x1="10" x2="10.01" y1="16" y2="16"/></svg>`,
  cloud: `<svg class="ac-ico" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/><path d="M9.5 14.5h5"/></svg>`,
  network: `<svg class="ac-ico" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2.5" width="6" height="5.5" rx="1.4"/><rect x="2.5" y="16" width="6" height="5.5" rx="1.4"/><rect x="15.5" y="16" width="6" height="5.5" rx="1.4"/><path d="M12 8v4"/><path d="M5.5 16v-2a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v2"/></svg>`,
  plug: `<svg class="ac-ico" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v4a6 6 0 0 1-12 0V8Z"/></svg>`,
  gitlab: `<svg class="ac-ico" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 13.29-3.33-10a.42.42 0 0 0-.14-.18.38.38 0 0 0-.22-.11.39.39 0 0 0-.23.07.42.42 0 0 0-.14.18l-2.26 6.67H8.32L6.1 3.26a.42.42 0 0 0-.1-.18.38.38 0 0 0-.26-.08.39.39 0 0 0-.23.07.42.42 0 0 0-.14.18L2 13.29a.74.74 0 0 0 .27.83L12 21l9.69-6.88a.71.71 0 0 0 .31-.83Z"/></svg>`,
  github: `<svg class="ac-ico" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4"/><path d="M9 18c-4.51 2-5-2-7-2"/></svg>`,
});

const TONE_CLASS = {
  blue: 'ac-tone-blue',
  indigo: 'ac-tone-indigo',
  teal: 'ac-tone-teal',
  green: 'ac-tone-green',
  amber: 'ac-tone-amber',
  rose: 'ac-tone-rose',
};

const TONE_KEYS = ['indigo', 'blue', 'teal', 'green', 'amber', 'rose'];

const AVATAR_ASSET_VER = 'xiaohei1';

export const ROLE_AVATAR_COLLECTIONS = Object.freeze([
  '全部',
  '统筹协作',
  '观察守护',
  '探索创造',
  '整理日常',
]);

export const ROLE_AVATAR_PRESETS = Object.freeze([
  // 统筹协作 (6)
  { id: 'chief', group: '统筹协作', label: '林间向导', desc: '沉着统筹，领队收好每一项交付。', url: `/avatars/roles/chief.png?v=${AVATAR_ASSET_VER}` },
  { id: 'scout', group: '统筹协作', label: '巡林领队', desc: '先去陌生的地方探路，再带大家出发。', url: `/avatars/roles/scout.png?v=${AVATAR_ASSET_VER}` },
  { id: 'planner', group: '统筹协作', label: '罗盘规划', desc: '把模糊目标拆成路径和里程碑。', url: `/avatars/roles/planner.png?v=${AVATAR_ASSET_VER}` },
  { id: 'supervisor', group: '统筹协作', label: '秒表监工', desc: '盯进度，发现停滞就提醒，发现偏差就叫停。', url: `/avatars/roles/supervisor.png?v=${AVATAR_ASSET_VER}` },
  { id: 'mediator', group: '统筹协作', label: '拼图协调', desc: '听懂各方约束，协调上下游交接。', url: `/avatars/roles/mediator.png?v=${AVATAR_ASSET_VER}` },
  { id: 'messenger', group: '统筹协作', label: '信使', desc: '把信息准确送达，再核对回执。', url: `/avatars/roles/messenger.png?v=${AVATAR_ASSET_VER}` },
  // 观察守护 (4)
  { id: 'operator', group: '观察守护', label: '夜巡员', desc: '头灯代表巡检、排障时的沉着。', url: `/avatars/roles/operator.png?v=${AVATAR_ASSET_VER}` },
  { id: 'reviewer', group: '观察守护', label: '琥珀鉴查', desc: '放大镜代表耐心核对细节。', url: `/avatars/roles/reviewer.png?v=${AVATAR_ASSET_VER}` },
  { id: 'guardian', group: '观察守护', label: '守门人', desc: '盾牌代表谨慎核验授权。', url: `/avatars/roles/guardian.png?v=${AVATAR_ASSET_VER}` },
  { id: 'responder', group: '观察守护', label: '救援值班', desc: '面对突发情况先稳住局面，再安排恢复。', url: `/avatars/roles/responder.png?v=${AVATAR_ASSET_VER}` },
  // 探索创造 (5)
  { id: 'developer', group: '探索创造', label: '蓝镜工匠', desc: '护目镜代表专注构建、反复调试。', url: `/avatars/roles/developer.png?v=${AVATAR_ASSET_VER}` },
  { id: 'researcher', group: '探索创造', label: '林野观察', desc: '望远镜代表好奇和求证。', url: `/avatars/roles/researcher.png?v=${AVATAR_ASSET_VER}` },
  { id: 'creator', group: '探索创造', label: '灵感画师', desc: '贝雷帽与画笔代表创作。', url: `/avatars/roles/creator.png?v=${AVATAR_ASSET_VER}` },
  { id: 'experimenter', group: '探索创造', label: '烧瓶实验', desc: '先提出假设，再用小实验验证。', url: `/avatars/roles/experimenter.png?v=${AVATAR_ASSET_VER}` },
  { id: 'storyteller', group: '探索创造', label: '羽笔叙事', desc: '把零散素材讲成脉络清楚的故事。', url: `/avatars/roles/storyteller.png?v=${AVATAR_ASSET_VER}` },
  // 整理日常 (4)
  { id: 'office', group: '整理日常', label: '珊瑚文书', desc: '领结与公文包代表有条理地整理交付。', url: `/avatars/roles/office.png?v=${AVATAR_ASSET_VER}` },
  { id: 'archivist', group: '整理日常', label: '书库管理', desc: '维护版本和出处，让旧资料随时找得回来。', url: `/avatars/roles/archivist.png?v=${AVATAR_ASSET_VER}` },
  { id: 'treasurer', group: '整理日常', label: '算盘管家', desc: '逐笔核对开支，留意资源和预算。', url: `/avatars/roles/treasurer.png?v=${AVATAR_ASSET_VER}` },
  { id: 'custom', group: '整理日常', label: '新伙伴', desc: '素色小黑，等待你定义职责。', url: `/avatars/roles/custom.png?v=${AVATAR_ASSET_VER}` },
]);

const ROLE_AVATAR_PRESET_MAP = new Map(ROLE_AVATAR_PRESETS.map((p) => [p.id, p]));
const LEGACY_AVATAR_KEY_ALIASES = Object.freeze({
  architect: 'planner',
  analyst: 'treasurer',
  default: 'custom',
});

export function normalizeRoleLookKey(val) {
  const s = String(val || '').trim();
  if (!s || s.startsWith('data:image/')) return '';
  const pathMatch = s.match(/^\/avatars\/roles\/([a-z0-9_-]+)\.(?:png|jpg|jpeg|webp|svg)(?:\?.*)?$/i);
  const rawKey = (pathMatch ? pathMatch[1] : s).toLowerCase();
  const mapped = LEGACY_AVATAR_KEY_ALIASES[rawKey] || rawKey;
  if (ROLE_AVATAR_PRESET_MAP.has(mapped)) return mapped;
  if (rawKey.startsWith('avatarsroles') && rawKey.endsWith('png')) {
    const mid = rawKey.slice('avatarsroles'.length, -3);
    const midMapped = LEGACY_AVATAR_KEY_ALIASES[mid] || mid;
    if (ROLE_AVATAR_PRESET_MAP.has(midMapped)) return midMapped;
  }
  return '';
}

export function resolveRoleLookKey(role) {
  if (!role || typeof role !== 'object') return '';
  const av = String(role.avatar || '').trim();
  if (av.startsWith('data:image/')) return '';
  const fromAv = normalizeRoleLookKey(av);
  if (fromAv) return fromAv;
  const idLower = String(role.id || '').trim().toLowerCase();
  const fromId = LEGACY_AVATAR_KEY_ALIASES[idLower] || idLower;
  if (ROLE_AVATAR_PRESET_MAP.has(fromId) && (!av || /^[a-z0-9_-]{3,}$/i.test(av))) {
    return fromId;
  }
  if (!av || /^[a-z0-9_-]{3,}$/i.test(av)) {
    return 'custom';
  }
  return '';
}

export function roleBadgeText(r, fallbackName = '') {
  if (!r) {
    const fb = String(fallbackName || '').trim();
    return fb ? fb.slice(0, 1) : 'A';
  }
  const av = String(r.avatar || '').trim();
  if (
    av &&
    !av.startsWith('/') &&
    !av.startsWith('data:') &&
    !(av.length > 2 && /^[\x00-\x7F]+$/.test(av))
  ) {
    return av.slice(0, 2);
  }
  if (r.shortLabel && String(r.shortLabel).trim()) {
    return String(r.shortLabel).trim().slice(0, 2);
  }
  const nm = String(r.name || fallbackName || r.id || 'A').trim();
  return nm.slice(0, 1) || 'A';
}

export function roleToneClass(r) {
  if (r?.tone && TONE_CLASS[r.tone]) {
    return TONE_CLASS[r.tone];
  }
  const key = String(r?.id || r?.name || '');
  if (!key) return TONE_CLASS.blue;
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return TONE_CLASS[TONE_KEYS[hash % TONE_KEYS.length]];
}

export function resolveRoleAvatarUrl(role) {
  if (!role || typeof role !== 'object') return '';
  const av = String(role.avatar || '').trim();
  if (av.startsWith('data:image/')) {
    return av;
  }
  const lookKey = resolveRoleLookKey(role);
  if (lookKey) {
    return `/avatars/roles/${lookKey}.png?v=${AVATAR_ASSET_VER}`;
  }
  if (av.startsWith('/avatars/roles/')) {
    return av;
  }
  return '';
}

export function renderRoleAvatar(role, sizeCls = '') {
  const safeRole = role && typeof role === 'object' ? role : { id: '', name: String(role || 'A') };
  const toneCls = roleToneClass(safeRole);
  const badgeText = roleBadgeText(safeRole, safeRole.name || safeRole.id || 'A');
  const avatarUrl = resolveRoleAvatarUrl(safeRole);
  const clsParts = ['ac-sq', sizeCls, toneCls].filter(Boolean).join(' ');
  if (avatarUrl) {
    return `<span class="ac-sq ac-has-img ${sizeCls ? `${sizeCls} ` : ''}${toneCls}"><img class="ac-avatar-img" src="${esc(avatarUrl)}" alt="${esc(safeRole.name || safeRole.id || 'Agent')}" loading="lazy" /><span class="ac-avatar-fallback">${esc(badgeText)}</span></span>`;
  }
  return `<span class="${clsParts}">${esc(badgeText)}</span>`;
}

export function bindAvatarImageFallback(rootEl) {
  if (!rootEl || typeof rootEl.addEventListener !== 'function') return () => {};
  const onImgErr = (e) => {
    if (e?.target?.classList?.contains('ac-avatar-img')) {
      e.target.closest('.ac-sq')?.classList.add('img-failed');
    }
  };
  rootEl.addEventListener('error', onImgErr, true);
  return () => rootEl.removeEventListener('error', onImgErr, true);
}

if (typeof document !== 'undefined') {
  bindAvatarImageFallback(document);
}

function renderAvatarPickerGrid(
  selectedVal,
  attrName,
  extraAttrs = '',
  activeGroup = '全部',
  groupAttr = '',
  { gridCls = '', avatarSize = 'lg' } = {}
) {
  const selKey = normalizeRoleLookKey(selectedVal) || 'custom';
  const selPreset = ROLE_AVATAR_PRESET_MAP.get(selKey) || ROLE_AVATAR_PRESETS[ROLE_AVATAR_PRESETS.length - 1];
  const visibleItems =
    activeGroup && activeGroup !== '全部'
      ? ROLE_AVATAR_PRESETS.filter((p) => p.group === activeGroup)
      : ROLE_AVATAR_PRESETS;

  return `
    ${
      groupAttr
        ? `<div class="ac-avatar-group-tabs" role="tablist" aria-label="罗小黑角色外观分类">
            ${ROLE_AVATAR_COLLECTIONS.map((g) => {
              const count = g === '全部' ? ROLE_AVATAR_PRESETS.length : ROLE_AVATAR_PRESETS.filter((p) => p.group === g).length;
              return `<button type="button" class="ac-avatar-group-btn ${activeGroup === g ? 'active' : ''}" ${groupAttr}="${esc(g)}">${esc(g)} <small>${count}</small></button>`;
            }).join('')}
          </div>`
        : ''
    }
    <div class="ac-avatar-picker-grid ${esc(gridCls)}">
      ${visibleItems
        .map((p) => {
          const isSel = selKey === p.id;
          return `
          <button
            type="button"
            class="ac-avatar-pick-btn ${isSel ? 'active' : ''}"
            ${attrName}="${esc(p.id)}"
            data-preset-id="${esc(p.id)}"
            data-look-group="${esc(p.group)}"
            ${extraAttrs}
            title="${esc(`${p.label} · ${p.desc}`)}"
          >
            ${renderRoleAvatar({ id: p.id, name: p.label, avatar: p.id }, avatarSize)}
            <span class="ac-avatar-pick-lbl">${esc(p.label)}</span>
          </button>
        `;
        })
        .join('')}
    </div>
    <div class="ac-avatar-pick-caption" data-avatar-caption>
      <b>${esc(selPreset.label)}</b>
      <span>${esc(selPreset.desc)}</span>
    </div>
  `;
}

const ROUTE_MODE_LABELS = {
  continuous: { text: '连续回复直通', cls: 'ok' },
  steward: { text: '群管家分配', cls: 'indigo' },
  mention: { text: '显式 @ 点名', cls: 'blue' },
  quote: { text: '引用原消息', cls: 'teal' },
  topic_return: { text: '跨话题回切', cls: 'teal' },
  schedule: { text: '定时调度触发', cls: 'amber' },
  team_egm: { text: '团队 + EGM 自动审核', cls: 'indigo' },
  group_greeting: { text: '智能群响', cls: 'indigo' },
  broadcast_all: { text: '全员响应', cls: 'indigo' },
  break_sticky: { text: '群管家重派', cls: 'ok' },
  llm_judge: { text: '群管家裁判', cls: 'indigo' },
  auto_age_fold: { text: '按天自动归档', cls: 'teal' },
};

export function fmtClock(isoOrMs) {
  if (!isoOrMs) return '';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '';
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

export function fmtElapsed(ms) {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1000) return `${Math.round(n)}ms`;
  if (n < 60000) return `${(n / 1000).toFixed(1)}s`;
  const m = Math.floor(n / 60000);
  const s = Math.round((n % 60000) / 1000);
  return `${m}m${s}s`;
}

function fmtTokens(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(Math.round(num));
}

function fmtCompactInt(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num)) return '0';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 10_000) return `${(num / 1000).toFixed(1)}k`;
  return Math.round(num).toLocaleString('zh-CN');
}

function hitRatePct(rate) {
  if (rate === null || rate === undefined) return null;
  const n = Number(rate);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(100, n <= 1 ? n * 100 : n);
}

function fmtHitRate(rate) {
  const pct = hitRatePct(rate);
  if (pct === null) return '—';
  return `${pct.toFixed(1)}%`;
}

function quotaToneClass(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return '';
  if (n > 40) return 'ok';
  if (n >= 15) return 'warn';
  return 'danger';
}

export function shortModelName(modelId) {
  const s = String(modelId || '').trim();
  if (!s) return '';
  return s.replace(/^antigravity\//i, '');
}

function classifyClientModelFamily(entryOrId) {
  const id = String(typeof entryOrId === 'string' ? entryOrId : entryOrId?.id || entryOrId?.model || '').toLowerCase();
  const provider = String(typeof entryOrId === 'object' && entryOrId ? entryOrId.provider || '' : '').toLowerCase();
  if (provider === 'antigravity' || provider === 'google' || provider === 'gemini' || id.startsWith('antigravity/') || id.includes('gemini')) {
    return 'gemini';
  }
  if (provider === 'deepseek' || id.includes('deepseek')) return 'deepseek';
  if (provider === 'openai' || provider === 'gpt' || provider === 'codex' || /(?:^|[/._-])(?:gpt|codex|o[134](?:[-.]|$))/.test(id)) {
    return 'codex';
  }
  return 'other';
}

const DONUT_PALETTE = [
  '#007AFF',
  '#5856D6',
  '#0EA5E9',
  '#10B981',
  '#F59E0B',
  '#EC4899',
  '#8B5CF6',
  '#EF4444',
];

const GW_MODEL_TEMPLATES = Object.freeze([
  {
    id: 'deepseek-chat',
    label: 'DeepSeek Chat',
    modelName: 'deepseek-chat',
    providerModel: 'deepseek/deepseek-chat',
    apiBase: 'https://api.deepseek.com/v1',
    customLlmProvider: 'deepseek',
  },
  {
    id: 'deepseek-reasoner',
    label: 'DeepSeek Reasoner',
    modelName: 'deepseek-reasoner',
    providerModel: 'deepseek/deepseek-reasoner',
    apiBase: 'https://api.deepseek.com/v1',
    customLlmProvider: 'deepseek',
  },
  {
    id: 'gemini-openai',
    label: 'Gemini (OpenAI 兼容)',
    modelName: 'gemini-2.5-pro',
    providerModel: 'openai/gemini-2.5-pro',
    apiBase: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    customLlmProvider: 'openai',
  },
  {
    id: 'custom-openai',
    label: '自定义 OpenAI 兼容',
    modelName: 'custom-model',
    providerModel: 'openai/custom-model',
    apiBase: 'https://api.example.com/v1',
    customLlmProvider: 'openai',
  },
]);

function buildSmoothSplinePath(pts, minY = -Infinity, maxY = Infinity) {
  if (!Array.isArray(pts) || pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  const clampY = (y) => Math.min(maxY, Math.max(minY, y));
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = clampY(p1.y + (p2.y - p0.y) / 6);
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = clampY(p2.y - (p3.y - p1.y) / 6);
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function renderKpiIconSvg(kind) {
  if (kind === 'tok') {
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="acIcTok" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#007AFF"/><stop offset="100%" stop-color="#5856D6"/></linearGradient></defs><path d="M12 2.5L14.6 9.4L21.5 12L14.6 14.6L12 21.5L9.4 14.6L2.5 12L9.4 9.4Z" fill="url(#acIcTok)"/><circle cx="18.5" cy="5.5" r="1.7" fill="#38BDF8"/></svg>`;
  }
  if (kind === 'req') {
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="acIcReq" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#34C759"/><stop offset="100%" stop-color="#0EA5E9"/></linearGradient></defs><circle cx="12" cy="12" r="8.5" fill="none" stroke="url(#acIcReq)" stroke-width="2" stroke-dasharray="38 14" stroke-linecap="round"/><circle cx="12" cy="12" r="4.5" fill="none" stroke="url(#acIcReq)" stroke-width="1.8" opacity="0.72"/><circle cx="12" cy="12" r="2" fill="url(#acIcReq)"/><path d="M12 12L17.2 6.8" stroke="url(#acIcReq)" stroke-width="2" stroke-linecap="round"/></svg>`;
  }
  if (kind === 'cache') {
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="acIcCache" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0EA5E9"/><stop offset="100%" stop-color="#2DD4BF"/></linearGradient></defs><path d="M13.4 2.5L5.8 13H11.6L10.6 21.5L18.2 11H12.4Z" fill="url(#acIcCache)"/></svg>`;
  }
  if (kind === 'sched_total') {
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="acIcSchTot" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#007AFF"/><stop offset="100%" stop-color="#5856D6"/></linearGradient></defs><circle cx="12" cy="12.5" r="8" fill="none" stroke="url(#acIcSchTot)" stroke-width="2"/><path d="M12 8V12.6L15.2 14.5M8.5 3.2H15.5" fill="none" stroke="url(#acIcSchTot)" stroke-width="2" stroke-linecap="round"/></svg>`;
  }
  if (kind === 'sched_active') {
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="acIcSchAct" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#34C759"/><stop offset="100%" stop-color="#0EA5E9"/></linearGradient></defs><circle cx="12" cy="12" r="8.5" fill="none" stroke="url(#acIcSchAct)" stroke-width="1.9"/><path d="M10.2 8.6L15.8 12L10.2 15.4Z" fill="url(#acIcSchAct)"/></svg>`;
  }
  if (kind === 'sched_dsh') {
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="acIcSchDsh" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#5856D6"/><stop offset="100%" stop-color="#EC4899"/></linearGradient></defs><path d="M4.5 9.5A7.5 7.5 0 0 1 18.2 6.8L19.8 8.5M19.5 14.5A7.5 7.5 0 0 1 5.8 17.2L4.2 15.5" fill="none" stroke="url(#acIcSchDsh)" stroke-width="2" stroke-linecap="round"/><path d="M19.8 4.8V8.6H16M4.2 19.2V15.4H8" fill="none" stroke="url(#acIcSchDsh)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
  if (kind === 'sched_local') {
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="acIcSchLoc" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0EA5E9"/><stop offset="100%" stop-color="#10B981"/></linearGradient></defs><rect x="3.5" y="4.5" width="17" height="15" rx="4" fill="none" stroke="url(#acIcSchLoc)" stroke-width="1.9"/><path d="M7.5 10L10.2 12L7.5 14M12.2 14H16.2" fill="none" stroke="url(#acIcSchLoc)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
  if (kind === 'mcp_tools') {
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="acIcMcpTl" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#007AFF"/><stop offset="100%" stop-color="#5856D6"/></linearGradient></defs><rect x="3.5" y="3.5" width="7.2" height="7.2" rx="2.2" fill="url(#acIcMcpTl)"/><rect x="13.3" y="3.5" width="7.2" height="7.2" rx="2.2" fill="none" stroke="url(#acIcMcpTl)" stroke-width="1.9"/><rect x="3.5" y="13.3" width="7.2" height="7.2" rx="2.2" fill="none" stroke="url(#acIcMcpTl)" stroke-width="1.9"/><rect x="13.3" y="13.3" width="7.2" height="7.2" rx="2.2" fill="url(#acIcMcpTl)" opacity="0.78"/></svg>`;
  }
  if (kind === 'mcp_tokens') {
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="acIcMcpTk" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#34C759"/><stop offset="100%" stop-color="#0EA5E9"/></linearGradient></defs><circle cx="8.5" cy="12" r="4.2" fill="none" stroke="url(#acIcMcpTk)" stroke-width="2"/><path d="M12.7 12H20.5M17.5 12V15.2M20 12V14.4" fill="none" stroke="url(#acIcMcpTk)" stroke-width="2" stroke-linecap="round"/></svg>`;
  }
  if (kind === 'mcp_guard') {
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="acIcMcpGd" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#F59E0B"/><stop offset="100%" stop-color="#EF4444"/></linearGradient></defs><path d="M12 3L19 6V11.6C19 16.2 16 19.8 12 21.2C8 19.8 5 16.2 5 11.6V6Z" fill="none" stroke="url(#acIcMcpGd)" stroke-width="1.9" stroke-linejoin="round"/><path d="M9.5 12.2L11.3 14L14.8 10.2" fill="none" stroke="url(#acIcMcpGd)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="acIcCat" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#5856D6"/><stop offset="100%" stop-color="#EC4899"/></linearGradient></defs><path d="M6.5 8.5L12 5L17.5 8.5M6.5 8.5L12 12L17.5 8.5M6.5 8.5V15.5L12 19L17.5 15.5V8.5M12 12V19" fill="none" stroke="url(#acIcCat)" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="5" r="2" fill="#5856D6"/><circle cx="6.5" cy="15.5" r="2" fill="#0EA5E9"/><circle cx="17.5" cy="15.5" r="2" fill="#EC4899"/></svg>`;
}

const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;
const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function tomorrowShanghaiYmd() {
  const d = new Date(Date.now() + 86400 * 1000 + SHANGHAI_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function fmtShanghaiDateTime(msOrIso) {
  if (!msOrIso) return '—';
  const ts = typeof msOrIso === 'number' ? msOrIso : Date.parse(String(msOrIso));
  if (!Number.isFinite(ts) || ts <= 0) return String(msOrIso || '—');
  const d = new Date(ts + SHANGHAI_OFFSET_MS);
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${m}-${day} ${hh}:${mm}`;
}

function fmtCountdown(msOrIso) {
  if (!msOrIso) return '未排期';
  const ts = typeof msOrIso === 'number' ? msOrIso : Date.parse(String(msOrIso));
  if (!Number.isFinite(ts) || ts <= 0) return '—';
  const diffSec = Math.round((ts - Date.now()) / 1000);
  if (diffSec <= 0) return '即将触发';
  if (diffSec < 60) return `${diffSec} 秒后`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟后`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  if (hrs < 24) return remMin > 0 ? `${hrs} 小时 ${remMin} 分后` : `${hrs} 小时后`;
  const days = Math.floor(hrs / 24);
  const remHr = hrs % 24;
  return remHr > 0 ? `${days} 天 ${remHr} 小时后` : `${days} 天后`;
}

function describeScheduleFreq(item) {
  const st = String(item?.scheduleType || item?.freq || 'daily').toLowerCase();
  const tm = item?.time || item?.timeHm || '09:00';
  if (st === 'cron') return `Cron ${item?.cronExpr || '*/30 * * * *'}`;
  if (st === 'interval') return `每 ${item?.intervalMinutes || 30} 分钟`;
  if (st === 'daily') return `每日 ${tm}`;
  if (st === 'weekdays') return `工作日 ${tm}`;
  if (st === 'weekly') {
    const wd = WEEKDAY_LABELS[Number(item?.weekday ?? 1)] || '周一';
    return `每${wd} ${tm}`;
  }
  if (st === 'once') return `单次 ${item?.date || ''} ${tm}`.trim();
  return `${st} ${tm}`;
}

const SCHED_TEMPLATES = Object.freeze([
  {
    id: 'morning-sec',
    label: '每日晨间全网安全与证书巡检',
    engine: 'local',
    name: '每日晨间全网安全与证书巡检',
    scheduleType: 'daily',
    time: '08:30',
    targetType: 'room_message',
    roleId: 'guardian',
    effort: 'medium',
    goal: '请执行每日晨间全网安全巡检：核查近 24 小时 WAF 攻击拦截与反代 502/504 异常、OpenLucky SSL 证书剩余有效期（低于 15 天高亮预警）及异常登录事件，输出结构化晨报。',
  },
  {
    id: 'pve-vps-30m',
    label: '每 30 分钟 PVE/VPS 异常快检',
    engine: 'local',
    name: '每 30 分钟 PVE/VPS 异常快检',
    scheduleType: 'cron',
    cronExpr: '*/30 * * * *',
    targetType: 'room_message',
    roleId: 'operator',
    effort: 'low',
    goal: '执行每 30 分钟基础设施快检：核查 PVE 宿主机与虚拟机运行状态、存储池水位及 VPS 节点连通性与订阅配额状态；正常时输出单行健康回执，异常时给出排障建议。',
  },
  {
    id: 'weekly-infra',
    label: '每周一生成基础设施周报入房',
    engine: 'local',
    name: '每周一生成基础设施周报入房',
    scheduleType: 'weekly',
    weekday: 1,
    time: '09:00',
    targetType: 'room_message',
    roleId: 'chief',
    effort: 'high',
    goal: '请汇总过去 7 天全网运行数据（VPS 与 Clash 订阅流量、Headscale 组网在线率、PVE 资源水位、WAF 拦截统计与模型额度消耗），生成《基础设施运行周报》并发入房间。',
  },
  {
    id: 'dsh-daily-tasks',
    label: '12 机 DSH 每日任务汇总',
    engine: 'dsh',
    name: '12 机 DSH 每日任务汇总',
    freq: 'daily',
    kind: 'tasks',
    time: '20:00',
    effort: 'medium',
    goal: '汇总今日 12 号机 DSH 执行的全部多角色任务、完成率、异常重试与关键产出摘要。',
  },
]);

const MCP_SCOPE_META = Object.freeze({
  read: {
    title: 'read · 只读查询 (18项)',
    badge: 'read',
    tone: 'ok',
    desc: '全栈只读巡检（总览/门户/网关/VPS/组网/反代/PVE/日志/聊天室/定时），默认必选',
  },
  write: {
    title: 'write · 常规运维 (13项)',
    badge: 'write',
    tone: 'blue',
    desc: '门户乐观锁单卡编辑、VPS 探针、OpenLucky 写前自动备份、PVE 快照备份、聊天室与定时调度',
  },
  high_risk: {
    title: '⚠️ high_risk · 高危控制 (8项)',
    badge: 'high_risk',
    tone: 'warn',
    desc: '系统设置/网关路由/删节点/WAF切换/PVE电源与销毁 · 仍受 PVE 受保护 VM 双重确认护栏约束',
  },
  personal_notes: {
    title: 'personal_notes · 随手记',
    badge: 'personal_notes',
    tone: 'teal',
    desc: '个人空间随手记查询、新建、编辑、归档与导出 Markdown 独立授权域',
  },
  personal_ledger: {
    title: '🔒 personal_ledger · 往来账',
    badge: 'personal_ledger',
    tone: 'indigo',
    desc: '个人往来账读写独立授权域 · 强制受二级 PIN 锁 (personal_ledger_lock) 与防爆破保护',
  },
});

const SKILL_CATEGORY_PRESETS = Object.freeze([
  { id: 'general', label: '通用', tone: 'blue' },
  { id: 'ops', label: '运维巡检', tone: 'teal' },
  { id: 'nas', label: '飞牛与存储', tone: 'green' },
  { id: 'dev', label: '研发协作', tone: 'indigo' },
  { id: 'office', label: '办公文档', tone: 'amber' },
  { id: 'life', label: '生活与效率', tone: 'rose' },
]);

const SKILL_CATEGORY_LEGACY = Object.freeze({
  report: { id: 'report', label: '汇报复盘', tone: 'amber' },
  security: { id: 'security', label: '安全审计', tone: 'rose' },
});

function getSkillCategoryMeta(rawCat) {
  const clean = String(rawCat || 'general').trim() || 'general';
  const lower = clean.toLowerCase();
  const preset = SKILL_CATEGORY_PRESETS.find((c) => c.id === lower || c.label === clean);
  if (preset) return preset;
  if (SKILL_CATEGORY_LEGACY[lower]) return SKILL_CATEGORY_LEGACY[lower];
  let hash = 0;
  for (let i = 0; i < clean.length; i += 1) {
    hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;
  }
  return { id: clean, label: clean, tone: TONE_KEYS[hash % TONE_KEYS.length] };
}

function parseSkillMdFrontmatter(markdown) {
  const raw = String(markdown || '').trim();
  if (!raw) return { name: '', command: '', category: 'general', description: '', instruction: '' };
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const meta = {};
  let body = raw;
  if (fmMatch) {
    body = String(fmMatch[2] || '').trim();
    for (const line of fmMatch[1].split(/\r?\n/)) {
      const m = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
      if (!m) continue;
      const k = m[1].trim().toLowerCase();
      const v = m[2].trim().replace(/^['"]|['"]$/g, '');
      if (v) meta[k] = v;
    }
  }
  let name = meta.name || meta.title || '';
  if (!name) {
    const h1 = body.match(/^#\s+(.+)$/m);
    if (h1) name = h1[1].trim();
  }
  return {
    name,
    command: meta.command || meta.cmd || '',
    category: meta.category || 'general',
    description: meta.description || meta.desc || '',
    instruction: body || raw,
  };
}

const MCP_DOMAIN_FILTERS = Object.freeze([
  { id: 'all', label: '全部', domains: null },
  { id: 'overview', label: '总览系统', domains: ['overview'] },
  { id: 'portal', label: '门户网关', domains: ['portal', 'gateway', 'iconhub'] },
  { id: 'vps', label: 'VPS订阅', domains: ['vps', 'sub'] },
  { id: 'mesh', label: 'Mesh组网', domains: ['mesh'] },
  { id: 'openlucky', label: 'OpenLucky/WAF', domains: ['openlucky'] },
  { id: 'pve', label: 'PVE虚拟化', domains: ['pve'] },
  { id: 'logs', label: '日志审计', domains: ['logs'] },
  { id: 'personal', label: '个人空间', domains: ['personal_notes', 'personal_ledger', 'personal'] },
  { id: 'ai', label: 'AI聊天与定时', domains: ['agent_chat', 'schedules'] },
]);

const MCP_DOMAIN_LABELS = Object.freeze({
  overview: '总览系统',
  portal: '统一门户',
  gateway: '透明网关',
  iconhub: 'IconHub',
  vps: 'VPS节点',
  sub: 'Clash订阅',
  mesh: 'Mesh组网',
  openlucky: 'OpenLucky/WAF',
  pve: 'PVE虚拟化',
  logs: '日志审计',
  personal_notes: '个人随手记',
  personal_ledger: '个人往来账',
  agent_chat: 'Agent聊天室',
  schedules: '定时任务',
});

function buildSampleMcpArgs(tool) {
  if (!tool) return '{}';
  const preset = {
    homenet_health: {},
    overview_get: {},
    settings_get: {},
    audits_list: { page: 1, limit: 10 },
    portal_get: { probe: false },
    gateway_routes_list: {},
    iconhub_list: { search: '' },
    vps_nodes_list: {},
    subscriptions_list: {},
    rules_list: {},
    mesh_overview: {},
    openlucky_overview: {},
    logs_query: { hours: 24, limit: 10 },
    pve_overview: {},
    chat_status: { messageLimit: 5 },
    schedules_list: { includeRemote: true },
    personal_notes_manage: { action: 'list', limit: 10 },
    personal_ledger_lock: { action: 'status' },
    personal_ledger_manage: { action: 'overview' },
    logs_cleanup: { action: 'preview_clear', filters: { hours: 24 } },
  };
  if (Object.prototype.hasOwnProperty.call(preset, tool.name)) {
    return JSON.stringify(preset[tool.name], null, 2);
  }
  const schema = tool.inputSchema || {};
  const props = schema.properties || {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const out = {};
  for (const [k, def] of Object.entries(props)) {
    if (!required.has(k) && Object.keys(out).length >= 3) continue;
    if (Array.isArray(def?.enum) && def.enum.length > 0) {
      out[k] = def.enum[0];
    } else if (def?.type === 'boolean') {
      out[k] = false;
    } else if (def?.type === 'integer' || def?.type === 'number') {
      out[k] = k === 'vmid' ? 100 : k === 'limit' ? 10 : 1;
    } else if (def?.type === 'array') {
      out[k] = [];
    } else if (def?.type === 'object') {
      out[k] = {};
    } else {
      out[k] = '';
    }
  }
  return JSON.stringify(out, null, 2);
}

function copyTextSafe(rawText, toastMsg = '已复制到剪贴板') {
  const str = String(rawText ?? '');
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard
      .writeText(str)
      .then(() => toast(toastMsg, 'ok'))
      .catch(() => fallbackCopyExec(str, toastMsg));
    return;
  }
  fallbackCopyExec(str, toastMsg);
}

function fallbackCopyExec(str, toastMsg) {
  try {
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast(toastMsg, 'ok');
  } catch {
    toast('复制失败，请手动选中复制', 'warn');
  }
}

function renderFamilyBrandSvg(family) {
  if (family === 'gemini') {
    // Official Google Antigravity arch emblem (blue -> indigo -> cyan/coral gradient A-ribbon)
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="acBrandAgL" x1="4" y1="21" x2="14" y2="3" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#34A853"/><stop offset="48%" stop-color="#4285F4"/><stop offset="100%" stop-color="#6366F1"/></linearGradient><linearGradient id="acBrandAgR" x1="11" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#4285F4"/><stop offset="55%" stop-color="#EA4335"/><stop offset="100%" stop-color="#FBBC05"/></linearGradient></defs><path d="M5.2 20.2C4.2 20.2 3.6 19.2 4.1 18.3L10.4 4.8C11.1 3.3 12.9 3.3 13.6 4.8L19.9 18.3C20.4 19.2 19.8 20.2 18.8 20.2C18.1 20.2 17.5 19.8 17.2 19.1L14.9 14.3C13.9 12.2 10.1 12.2 9.1 14.3L6.8 19.1C6.5 19.8 5.9 20.2 5.2 20.2Z" fill="url(#acBrandAgL)"/><path d="M12 3.7C12.7 3.7 13.3 4.1 13.6 4.8L19.9 18.3C20.4 19.2 19.8 20.2 18.8 20.2C18.1 20.2 17.5 19.8 17.2 19.1L14.2 12.8C13.6 11.5 12.8 10.6 12 10.2V3.7Z" fill="url(#acBrandAgR)" opacity="0.88"/></svg>`;
  }
  if (family === 'codex') {
    // Official OpenAI / Codex 6-petal rosette mark
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365 2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z"/></svg>`;
  }
  if (family === 'deepseek') {
    // Official DeepSeek cobalt-blue whale mark (#4D6BFE)
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="acBrandDs" x1="3" y1="5" x2="21" y2="19" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#4D6BFE"/><stop offset="100%" stop-color="#2563EB"/></linearGradient></defs><path fill="url(#acBrandDs)" d="M21.4 7.6c-.4-.3-.9-.1-1.3.3-.6.7-1.4 1.2-2.2 1.1-.4-.1-.8-.3-1.1-.7-.9-1.3-2.4-2.3-4.5-2.6-3.7-.6-7.3 1.3-9 4.5-1.4 2.7-.8 6 1.5 7.9 2.3 1.9 5.9 2.3 9.2 1.2 2.4-.8 4.3-2.4 5.4-4.5.8-1.5 1.3-3.2 1.6-4.8.2-.9.8-1.8.4-2.4zm-11.2 4.9c-.6 0-1.1-.5-1.1-1.1s.5-1.1 1.1-1.1 1.1.5 1.1 1.1-.5 1.1-1.1 1.1zm5.1 2.9c-1.7.9-3.9 1-5.6.2-.5-.2-.7-.8-.5-1.3.2-.5.8-.7 1.3-.5 1.2.6 2.8.5 4-.1.5-.3 1.1-.1 1.3.4.3.5.1 1-.5 1.3z"/></svg>`;
  }
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="var(--text-secondary)" stroke-width="1.9"/><circle cx="12" cy="12" r="3" fill="var(--text-secondary)"/></svg>`;
}

function renderSparklineSvg(daily = []) {
  const vals = (Array.isArray(daily) ? daily : []).slice(-14).map((d) => Number(d.totalTokens || 0));
  if (vals.length < 2) return '';
  const max = Math.max(1, ...vals);
  const W = 112;
  const H = 36;
  const padX = 4;
  const padY = 5;
  const pts = vals.map((v, i) => ({
    x: padX + (i / (vals.length - 1)) * (W - padX * 2),
    y: H - padY - (v / max) * (H - padY * 2),
  }));
  const lineD = buildSmoothSplinePath(pts, padY, H - padY);
  const areaD = `${lineD} L ${pts[pts.length - 1].x.toFixed(1)} ${H} L ${pts[0].x.toFixed(1)} ${H} Z`;
  const last = pts[pts.length - 1];
  return `
    <svg class="ac-spark-svg" viewBox="0 0 ${W} ${H}" aria-hidden="true">
      <defs>
        <linearGradient id="acSparkLine" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#007AFF"/>
          <stop offset="100%" stop-color="#5856D6"/>
        </linearGradient>
        <linearGradient id="acSparkFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#007AFF" stop-opacity="0.28"/>
          <stop offset="100%" stop-color="#5856D6" stop-opacity="0.02"/>
        </linearGradient>
      </defs>
      <path d="${areaD}" fill="url(#acSparkFill)"/>
      <path d="${lineD}" fill="none" stroke="url(#acSparkLine)" stroke-width="2" stroke-linecap="round"/>
      <circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="5.5" fill="#007AFF" fill-opacity="0.22" class="ac-spark-pulse"/>
      <circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="2.8" fill="#007AFF" stroke="var(--ios-surface)" stroke-width="1.2"/>
    </svg>
  `;
}

function renderArcGaugeSvg(pct) {
  const safePct = pct === null || pct === undefined ? 0 : Math.min(100, Math.max(0, Number(pct)));
  const r = 42;
  const cx = 58;
  const cy = 54;
  const semiC = Math.PI * r;
  const dashOff = semiC * (1 - safePct / 100);
  const rad = Math.PI * (1 - safePct / 100);
  const tipX = cx + r * Math.cos(rad);
  const tipY = cy - r * Math.sin(rad);
  return `
    <svg class="ac-arc-svg" viewBox="0 0 116 62" aria-hidden="true">
      <defs>
        <linearGradient id="acArcGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#0EA5E9"/>
          <stop offset="100%" stop-color="#2DD4BF"/>
        </linearGradient>
      </defs>
      <path d="M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}" fill="none" stroke="var(--ios-seg-track)" stroke-width="7.5" stroke-linecap="round"/>
      ${
        safePct > 0
          ? `<path class="ac-arc-val" style="--ring-c:${semiC.toFixed(1)};" d="M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}" fill="none" stroke="url(#acArcGrad)" stroke-width="7.5" stroke-linecap="round" stroke-dasharray="${semiC.toFixed(1)}" stroke-dashoffset="${dashOff.toFixed(1)}"/>`
          : ''
      }
      ${
        pct !== null && pct !== undefined && safePct > 0
          ? `<circle cx="${tipX.toFixed(1)}" cy="${tipY.toFixed(1)}" r="6" fill="#2DD4BF" fill-opacity="0.28"/><circle cx="${tipX.toFixed(1)}" cy="${tipY.toFixed(1)}" r="3.4" fill="#0EA5E9" stroke="var(--ios-surface)" stroke-width="1.4"/>`
          : ''
      }
    </svg>
  `;
}

function renderGeminiRingTile(label, bucket, gradId) {
  const pct = Math.min(100, Math.max(0, Number(bucket?.remainingPct ?? 0)));
  const tone = quotaToneClass(pct);
  const [c1, c2] =
    tone === 'ok'
      ? ['#22C55E', '#0EA5E9']
      : tone === 'warn'
        ? ['#F59E0B', '#FB923C']
        : ['#F43F5E', '#EF4444'];
  const r = 31;
  const c = 2 * Math.PI * r;
  const off = c * (1 - pct / 100);
  return `
    <div class="ac-ring-tile">
      <div class="ac-ring-gauge-box">
        <svg class="ac-ring-gauge-svg" viewBox="0 0 78 78" aria-hidden="true">
          <defs>
            <linearGradient id="${esc(gradId)}" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="${c1}"/>
              <stop offset="100%" stop-color="${c2}"/>
            </linearGradient>
          </defs>
          <circle cx="39" cy="39" r="${r}" fill="none" stroke="var(--ios-seg-track)" stroke-width="6.5"/>
          ${
            pct > 0
              ? `<circle class="ac-ring-anim" style="--ring-c:${c.toFixed(1)};" cx="39" cy="39" r="${r}" fill="none" stroke="url(#${esc(gradId)})" stroke-width="6.5" stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}"/>`
              : ''
          }
        </svg>
        <div class="ac-ring-gauge-center">
          <span class="ac-ring-gauge-pct">${esc(String(Math.round(pct)))}%</span>
          <span class="ac-ring-gauge-lbl">${esc(label)}</span>
        </div>
      </div>
      <span class="ac-pill ${tone || 'blue'} mono" style="font-size:10px;">${esc(bucket?.resetLabel || '正常计费周期')}</span>
    </div>
  `;
}

const CUSTOM_SKILLS_STORAGE_KEY = 'homenet.customSkills';

function normalizeCustomSkillEntry(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') return null;
  let cmd = String(raw.command || raw.cmd || '').trim();
  if (!cmd) return null;
  if (!cmd.startsWith('/')) cmd = `/${cmd}`;
  cmd = cmd.replace(/\s+/g, '');
  if (cmd.length < 2) return null;
  const title = String(raw.title || raw.label || cmd.slice(1)).trim().slice(0, 32) || cmd.slice(1);
  const prompt = String(raw.prompt || raw.desc || '').trim().slice(0, 1200);
  const id = String(raw.id || `cskill-${Date.now()}-${idx}`).trim();
  return { id, command: cmd, title, prompt };
}

function loadCustomSkills() {
  try {
    const raw = JSON.parse(localStorage.getItem(CUSTOM_SKILLS_STORAGE_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    raw.forEach((item, idx) => {
      const norm = normalizeCustomSkillEntry(item, idx);
      if (norm && !seen.has(norm.command.toLowerCase())) {
        seen.add(norm.command.toLowerCase());
        out.push(norm);
      }
    });
    return out;
  } catch {
    return [];
  }
}

function saveCustomSkills(list = []) {
  try {
    const clean = (Array.isArray(list) ? list : [])
      .map((item, idx) => normalizeCustomSkillEntry(item, idx))
      .filter(Boolean);
    localStorage.setItem(CUSTOM_SKILLS_STORAGE_KEY, JSON.stringify(clean));
    return clean;
  } catch {
    return Array.isArray(list) ? list : [];
  }
}

const LIFECYCLE_TRACE_TOOLS = new Set(['queued', 'running', 'completed', 'event', 'pending']);
const INTERNAL_META_TRACE_TOOLS = new Set([
  'dispatch',
  'model_gateway_chat',
  'model_gateway_error',
  'model_switch',
  'cancel',
  'interrupt_merge',
  'guided_note',
  'local_acp_fallback',
  'context_loader',
  'demo_exec_error',
]);
const FRIENDLY_TRACE_LABELS = {
  recall_cleared_history: '回溯已折叠/压缩历史',
};

function getTraceDisplayLabel(tr) {
  const rawTool = String(tr?.tool || '').trim().toLowerCase();
  const rawName = String(tr?.name || '').trim().toLowerCase();
  if (FRIENDLY_TRACE_LABELS[rawTool]) return FRIENDLY_TRACE_LABELS[rawTool];
  if (FRIENDLY_TRACE_LABELS[rawName]) return FRIENDLY_TRACE_LABELS[rawName];
  return String(tr?.name || tr?.tool || 'tool');
}

function isPlaceholderStreamingText(raw) {
  const s = String(raw || '').trim();
  if (!s) return true;
  if (s.length > 140) return false;
  return /正在思考与执行|正在排队|正在拉起协同频道|正在后台执行|正在生成|处理中…|思考执行中/.test(s);
}

function appendStreamingCaretToHtml(html) {
  const caret = '<span class="ac-stream-caret" aria-hidden="true"></span>';
  if (!html) return `<p>${caret}</p>`;
  const closingMatch = html.match(/(<\/(?:p|li|h[2-5]|blockquote|td|pre|code)>\s*)+$/i);
  if (closingMatch && typeof closingMatch.index === 'number') {
    return `${html.slice(0, closingMatch.index)}${caret}${html.slice(closingMatch.index)}`;
  }
  return `${html}${caret}`;
}

function renderStreamingMarkdownPreview(rawSlice, { roles: mdRoles = [] } = {}) {
  let safeText = String(rawSlice || '');
  const fenceCount = (safeText.match(/```/g) || []).length;
  if (fenceCount % 2 === 1) {
    safeText += '\n```';
  }
  const html = renderMarkdownLite(safeText, { roles: mdRoles });
  return appendStreamingCaretToHtml(html);
}

function fmtLiveThinkingSec(ms) {
  const sec = Math.max(0, Number(ms || 0)) / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const rem = Math.floor(sec % 60);
  return `${m}m${String(rem).padStart(2, '0')}s`;
}

function isLifecycleOnlyTrace(tr) {
  if (!tr || typeof tr !== 'object') return false;
  const name = String(tr.name || tr.tool || '').trim().toLowerCase();
  if (!LIFECYCLE_TRACE_TOOLS.has(name)) return false;
  const out = String(tr.output || '').trim().toLowerCase();
  return !tr.args && (!out || out === name || LIFECYCLE_TRACE_TOOLS.has(out));
}

function isInternalMetaTrace(tr) {
  if (!tr || typeof tr !== 'object') return false;
  const toolKey = String(tr.tool || '').trim().toLowerCase();
  const nameKey = String(tr.name || '').trim().toLowerCase();
  return (
    (Boolean(toolKey) && INTERNAL_META_TRACE_TOOLS.has(toolKey)) ||
    (Boolean(nameKey) && INTERNAL_META_TRACE_TOOLS.has(nameKey))
  );
}

function isNonToolTrace(tr) {
  if (!tr || typeof tr !== 'object') return true;
  return isLifecycleOnlyTrace(tr) || isInternalMetaTrace(tr);
}

export function classifyReplyStyle(m, content, role = null) {
  const status = String(m?.status || '').toLowerCase();
  if (['failed', 'error', 'expired'].includes(status)) {
    return { kind: 'alert', tone: 'danger', label: '异常提示' };
  }
  if (['waiting_approval', 'approval_required'].includes(status) || m?.approval?.state === 'pending') {
    return { kind: 'alert', tone: 'warn', label: '待审批确认' };
  }

  const raw = String(content || '').trim();
  const roleId = String(m?.roleId || role?.id || '').toLowerCase();
  const hasCodeFence = /```[\s\S]*?```/.test(raw);
  const hasHeading = /(?:^|\n)#{1,4}\s+\S/.test(raw);
  const hasTable = /(?:^|\n)\|.+\|\s*\n\|[\s:|-]+\|/.test(raw);
  const hasList = /(?:^|\n)\s*(?:[-*•]|\d+[.)])\s+\S/.test(raw);
  const hasQuote = /(?:^|\n)>\s+\S/.test(raw);
  const inlineCodeCount = (raw.match(/`[^`\n]+`/g) || []).length;
  const paraCount = raw ? raw.split(/\n\s*\n/).filter((p) => p.trim()).length : 0;

  if (hasCodeFence || (inlineCodeCount >= 3 && (roleId === 'developer' || roleId === 'operator' || roleId === 'guardian'))) {
    return { kind: 'code', tone: 'tech', label: '工程技术' };
  }

  if (roleId === 'creator' && !hasTable && !hasCodeFence && raw.length >= 60) {
    return { kind: 'creative', tone: 'editorial', label: '灵感创作' };
  }

  if (hasHeading || hasTable || (hasList && (raw.length >= 160 || paraCount >= 2)) || (hasQuote && raw.length >= 140) || raw.length > 260) {
    return { kind: 'report', tone: 'doc', label: '结构化回复' };
  }

  return { kind: 'casual', tone: 'chat', label: '对话' };
}

const htmlPreviewRegistry = new Map();
const htmlPreviewCollapsedKeys = new Set();
const htmlPreviewViewportMode = new Map(); // key -> 'desktop' | 'mobile'

function closeMinimalHtmlTags(rawHtml) {
  let doc = String(rawHtml || '').trim();
  if (!doc) return '';
  // Strip any incomplete trailing tag cut off mid-token
  doc = doc.replace(/<[^>]*$/, '');
  const openScripts = (doc.match(/<script[\s>]/gi) || []).length;
  const closeScripts = (doc.match(/<\/script>/gi) || []).length;
  if (openScripts > closeScripts) doc += '\n</script>';
  const openStyles = (doc.match(/<style[\s>]/gi) || []).length;
  const closeStyles = (doc.match(/<\/style>/gi) || []).length;
  if (openStyles > closeStyles) doc += '\n</style>';
  const hasFullDoc = /<!doctype\s+html|<html[\s>]/i.test(doc);
  if (hasFullDoc) {
    if (/<head[\s>]/i.test(doc) && !/<\/head>/i.test(doc) && !/<body[\s>]/i.test(doc)) {
      doc += '\n</head><body>';
    }
    if (!/<\/body>/i.test(doc)) doc += '\n</body>';
    if (!/<\/html>/i.test(doc)) doc += '\n</html>';
    return doc;
  }
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:16px;font-family:system-ui,-apple-system,sans-serif;box-sizing:border-box;background:#fff;color:#0f172a;}</style></head><body>${doc}</body></html>`;
}

function isPreviewableHtmlFence(lang, body) {
  const cleanBody = String(body || '').trim();
  if (cleanBody.length < 60) return { ok: false, isSvg: false };
  const normLang = String(lang || '').trim().toLowerCase();
  const isHtmlFence = normLang === 'html' || normLang === 'htm';
  const isSvgFence = normLang === 'svg' && /<svg[\s>]/i.test(cleanBody);
  const looksLikeHtmlDoc =
    isHtmlFence &&
    /(?:<!doctype\s+html|<html[\s>]|<body[\s>]|<style[\s>]|<script[\s>]|<(?:div|section|main|header|nav|canvas|form|table)[\s>])/i.test(
      cleanBody
    );
  return { ok: looksLikeHtmlDoc || isSvgFence, isSvg: isSvgFence };
}

function extractPreviewableHtmlBlocks(rawMarkdown) {
  const src = String(rawMarkdown || '').replace(/\r\n?/g, '\n');
  if (!src.includes('```')) return [];
  const results = [];
  const fenceRe = /```([a-zA-Z0-9_-]*)\s*\n([\s\S]*?)```/g;
  let m;
  while ((m = fenceRe.exec(src)) !== null) {
    const lang = String(m[1] || '').trim().toLowerCase();
    const body = String(m[2] || '').trim();
    const check = isPreviewableHtmlFence(lang, body);
    if (!check.ok) continue;
    const isSvgFence = check.isSvg;

    let title = isSvgFence ? 'SVG 图形预览' : 'HTML 页面预览';
    const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch && titleMatch[1]) {
      const cleanTitle = titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 64);
      if (cleanTitle) title = cleanTitle;
    }

    const isFullDoc = /<!doctype\s+html|<html[\s>]/i.test(body);
    const htmlDoc = isFullDoc
      ? body
      : `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;padding:16px;font-family:system-ui,-apple-system,sans-serif;box-sizing:border-box;background:#fff;color:#0f172a;}</style></head><body>${body}</body></html>`;

    const preferMobile =
      !isSvgFence &&
      /(?:移动端|手机端|mobile|max-width:\s*(?:3\d\d|4[0-8]\d)px|iphone|app\s*前端)/i.test(
        `${title}\n${body.slice(0, 1800)}`
      );

    results.push({
      lang: isSvgFence ? 'svg' : 'html',
      title,
      htmlDoc,
      preferMobile,
      truncated: false,
    });
    if (results.length >= 2) break;
  }

  // Fallback for legacy/truncated responses with an unclosed ```html fence
  if (!results.length) {
    const unclosedMatch = src.match(/```(?:html|htm)\s*\n([\s\S]+)$/i);
    if (unclosedMatch && unclosedMatch[1]) {
      const body = String(unclosedMatch[1]).trim();
      if (
        body.length >= 120 &&
        /(?:<!doctype\s+html|<html[\s>]|<style[\s>])/i.test(body)
      ) {
        let title = 'HTML 页面预览';
        const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        if (titleMatch && titleMatch[1]) {
          const cleanTitle = titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 64);
          if (cleanTitle) title = cleanTitle;
        }
        const htmlDoc = closeMinimalHtmlTags(body);
        const preferMobile = /(?:移动端|手机端|mobile|max-width:\s*(?:3\d\d|4[0-8]\d)px|iphone|app\s*前端)/i.test(
          `${title}\n${body.slice(0, 1800)}`
        );
        results.push({
          lang: 'html',
          title,
          htmlDoc,
          preferMobile,
          truncated: true,
        });
      }
    }
  }

  return results;
}

function stripPreviewableHtmlBlocks(rawMarkdown) {
  const src = String(rawMarkdown || '').replace(/\r\n?/g, '\n');
  if (!src.includes('```')) return src.trim();
  let removed = 0;
  const fenceRe = /```([a-zA-Z0-9_-]*)\s*\n([\s\S]*?)```/g;
  let stripped = src.replace(fenceRe, (full, lang, body) => {
    if (removed >= 2) return full;
    const check = isPreviewableHtmlFence(lang, body);
    if (!check.ok) return full;
    removed += 1;
    return '';
  });
  if (removed === 0) {
    const unclosedRe = /```(?:html|htm)\s*\n([\s\S]+)$/i;
    const unclosedMatch = stripped.match(unclosedRe);
    if (unclosedMatch && unclosedMatch[1]) {
      const body = String(unclosedMatch[1]).trim();
      if (
        body.length >= 120 &&
        /(?:<!doctype\s+html|<html[\s>]|<style[\s>])/i.test(body)
      ) {
        stripped = stripped.slice(0, unclosedMatch.index);
      }
    }
  }
  return stripped.replace(/\n{3,}/g, '\n\n').trim();
}

async function ensureHtmlPreviewDoc(entry) {
  if (!entry) return '';
  if (entry.htmlDoc) return entry.htmlDoc;
  if (!entry.previewUrl) return '';
  if (!entry._fetchPromise) {
    entry._fetchPromise = fetch(entry.previewUrl, { credentials: 'same-origin' })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then((text) => {
        entry.htmlDoc = text;
        return text;
      })
      .catch((err) => {
        entry._fetchPromise = null;
        throw err;
      });
  }
  return entry._fetchPromise;
}

function renderHtmlPreviewCardsHtml(msgId, rawMarkdown, htmlArtifacts = []) {
  const hasFileArtifacts = Array.isArray(htmlArtifacts) && htmlArtifacts.length > 0;
  const items = hasFileArtifacts
    ? htmlArtifacts
        .filter((art) => art && (art.previewUrl || art.id))
        .map((art, idx) => {
          const artId = String(art.id || '').trim();
          const rawUrl =
            String(art.previewUrl || '').trim() ||
            (artId ? `/api/agent-chat/artifacts/${encodeURIComponent(artId)}/content` : '');
          const previewUrl = safeUrl(rawUrl, { allowRelative: true });
          const title = String(art.title || art.filename || 'HTML 页面预览').trim() || 'HTML 页面预览';
          const filename = String(art.filename || `preview-${idx + 1}.html`).trim() || `preview-${idx + 1}.html`;
          return {
            artifactId: artId,
            previewUrl,
            title,
            filename,
            sizeBytes: Number(art.sizeBytes || 0) || 0,
            preferMobile: Boolean(art.preferMobile),
            truncated: Boolean(art.truncated),
            htmlDoc: '',
          };
        })
        .filter((item) => item.previewUrl)
    : extractPreviewableHtmlBlocks(rawMarkdown).map((blk, idx) => ({
        artifactId: '',
        previewUrl: '',
        title: blk.title,
        filename: `preview-${idx + 1}.html`,
        sizeBytes: 0,
        preferMobile: Boolean(blk.preferMobile),
        truncated: Boolean(blk.truncated),
        htmlDoc: blk.htmlDoc,
      }));

  if (!items.length) return '';

  return items
    .map((item, idx) => {
      const key = `${msgId || 'msg'}:${idx}`;
      const prev = htmlPreviewRegistry.get(key);
      const cachedDoc =
        item.htmlDoc ||
        (prev && item.previewUrl && prev.previewUrl === item.previewUrl && prev.htmlDoc ? prev.htmlDoc : '');
      const regEntry = {
        artifactId: item.artifactId,
        previewUrl: item.previewUrl,
        title: item.title,
        filename: item.filename,
        truncated: item.truncated,
        htmlDoc: cachedDoc,
        _fetchPromise: prev && item.previewUrl && prev.previewUrl === item.previewUrl ? prev._fetchPromise || null : null,
      };
      htmlPreviewRegistry.set(key, regEntry);

      const mode = htmlPreviewViewportMode.get(key) || (item.preferMobile ? 'mobile' : 'desktop');
      const collapsed = htmlPreviewCollapsedKeys.has(key);
      const downloadUrl = item.previewUrl
        ? `${item.previewUrl}${item.previewUrl.includes('?') ? '&' : '?'}download=1`
        : '';
      const needsLoad = Boolean(item.previewUrl && !cachedDoc);

      return `
        <div class="ac-html-preview-card ${collapsed ? 'is-collapsed' : ''}" data-html-preview-card="${esc(key)}">
          <div class="ac-html-preview-bar">
            <div class="ac-html-preview-left">
              <span class="ac-code-dots" aria-hidden="true"><i></i><i></i><i></i></span>
              <span class="ac-html-preview-badge">实时预览</span>
              ${
                item.truncated
                  ? `<span class="ac-html-trunc-badge" title="原始回复触及长度上限已截断，页面尾部内容可能不完整">已截断</span>`
                  : ''
              }
              <span class="ac-html-preview-title" title="${esc(item.title)}">${esc(item.title)}</span>
            </div>
            <div class="ac-html-preview-actions">
              <div class="ac-html-vp-seg" role="group" aria-label="预览视口">
                <button type="button" class="ac-html-vp-btn ${mode === 'desktop' ? 'active' : ''}" data-html-vp="${esc(key)}" data-vp-mode="desktop" title="桌面宽屏预览">桌面</button>
                <button type="button" class="ac-html-vp-btn ${mode === 'mobile' ? 'active' : ''}" data-html-vp="${esc(key)}" data-vp-mode="mobile" title="手机端 390px 预览">手机</button>
              </div>
              ${
                downloadUrl
                  ? `<a class="ac-html-act-btn ac-html-dl-btn" href="${esc(downloadUrl)}" download="${esc(item.filename)}" title="下载 HTML 文件">⬇ 下载 HTML</a>`
                  : ''
              }
              <button type="button" class="ac-html-act-btn" data-html-copy="${esc(key)}" title="复制 HTML 源码">复制源码</button>
              <button type="button" class="ac-html-act-btn" data-html-fullscreen="${esc(key)}" title="全屏交互预览">⤢ 全屏</button>
              <button type="button" class="ac-html-act-btn" data-html-newtab="${esc(key)}" title="在新标签页打开">↗ 新标签</button>
              <button type="button" class="ac-html-act-btn" data-html-collapse="${esc(key)}">${collapsed ? '展开' : '收起'}</button>
            </div>
          </div>
          ${
            item.truncated
              ? `<div class="ac-html-trunc-note">原始输出因长度上限在末尾截断，已自动补全闭合标签进行预览，页面尾部内容可能不完整。</div>`
              : ''
          }
          <div class="ac-html-preview-stage is-${mode}" data-html-stage="${esc(key)}">
            ${
              needsLoad
                ? `<div class="ac-html-loading" data-html-loading="${esc(key)}"><span class="ac-html-loading-spinner" aria-hidden="true"></span><span>正在加载 HTML 预览…</span></div>`
                : ''
            }
            <iframe
              class="ac-html-preview-frame"
              data-html-frame="${esc(key)}"
              title="${esc(item.title)}"
              sandbox="allow-scripts allow-forms allow-modals allow-popups"
              referrerpolicy="no-referrer"
            ></iframe>
          </div>
        </div>
      `;
    })
    .join('');
}

function openHtmlDocInNewTab(htmlDoc, title = 'HTML 预览') {
  if (!htmlDoc) return;
  const escapedSrcdoc = String(htmlDoc)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const shell = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title || 'HTML 预览')}</title><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#fff;}</style></head><body><iframe sandbox="allow-scripts allow-forms allow-modals" referrerpolicy="no-referrer" style="position:fixed;inset:0;width:100%;height:100%;border:0" srcdoc="${escapedSrcdoc}"></iframe></body></html>`;
  const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(shell)}`;
  window.open(dataUrl, '_blank', 'noopener,noreferrer');
}

async function openHtmlPreviewEntryInNewTab(entry) {
  if (!entry) return;
  const existingUrl = safeUrl(entry.previewUrl || '', { allowRelative: true });
  if (existingUrl) {
    window.open(existingUrl, '_blank', 'noopener,noreferrer');
    return;
  }
  const htmlDoc = entry.htmlDoc || '';
  if (!htmlDoc) return;
  try {
    const res = await apiPost('/api/agent-chat/artifacts', {
      title: entry.title || 'HTML 页面预览',
      filename: entry.filename || 'preview.html',
      category: 'html',
      kind: 'html',
      mimeType: 'text/html',
      content: htmlDoc,
    });
    const createdId = String(res?.artifact?.id || '').trim();
    const rawCreatedUrl =
      String(res?.artifact?.previewUrl || '').trim() ||
      (createdId ? `/api/agent-chat/artifacts/${encodeURIComponent(createdId)}/content` : '');
    const safeCreatedUrl = safeUrl(rawCreatedUrl, { allowRelative: true });
    if (safeCreatedUrl) {
      entry.artifactId = createdId || entry.artifactId;
      entry.previewUrl = safeCreatedUrl;
      window.open(safeCreatedUrl, '_blank', 'noopener,noreferrer');
      return;
    }
  } catch {
    // Fall back to opaque-origin sandboxed data:text/html iframe shell
  }
  openHtmlDocInNewTab(htmlDoc, entry.title);
}

function openHtmlPreviewFullscreen(key) {
  const entry = htmlPreviewRegistry.get(key);
  if (!entry) return;
  document.getElementById('acHtmlPreviewModal')?.remove();
  const downloadUrl = entry.previewUrl
    ? `${entry.previewUrl}${entry.previewUrl.includes('?') ? '&' : '?'}download=1`
    : '';
  const modal = document.createElement('div');
  modal.id = 'acHtmlPreviewModal';
  modal.className = 'ac-html-fs-backdrop';
  modal.innerHTML = `
    <div class="ac-html-fs-shell" role="dialog" aria-modal="true" aria-label="${esc(entry.title)}">
      <div class="ac-html-fs-head">
        <div class="ac-html-preview-left">
          <span class="ac-code-dots" aria-hidden="true"><i></i><i></i><i></i></span>
          <span class="ac-html-preview-badge">全屏预览</span>
          ${
            entry.truncated
              ? `<span class="ac-html-trunc-badge" title="原始回复触及长度上限已截断，页面尾部内容可能不完整">已截断</span>`
              : ''
          }
          <span class="ac-html-preview-title">${esc(entry.title)}</span>
        </div>
        <div class="ac-html-preview-actions">
          ${
            downloadUrl
              ? `<a class="ac-html-act-btn ac-html-dl-btn" href="${esc(downloadUrl)}" download="${esc(entry.filename || 'preview.html')}">⬇ 下载 HTML</a>`
              : ''
          }
          <button type="button" class="ac-html-act-btn" id="acHtmlFsNewTab">↗ 新标签打开</button>
          <button type="button" class="ac-html-act-btn is-close" id="acHtmlFsClose">✕ 关闭</button>
        </div>
      </div>
      <div class="ac-html-fs-body">
        ${
          !entry.htmlDoc && entry.previewUrl
            ? `<div class="ac-html-loading" id="acHtmlFsLoading"><span class="ac-html-loading-spinner" aria-hidden="true"></span><span>正在加载 HTML 预览…</span></div>`
            : ''
        }
        <iframe
          class="ac-html-fs-frame"
          sandbox="allow-scripts allow-forms allow-modals allow-popups"
          referrerpolicy="no-referrer"
          title="${esc(entry.title)}"
        ></iframe>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  const frame = modal.querySelector('.ac-html-fs-frame');
  if (entry.htmlDoc) {
    if (frame) frame.srcdoc = entry.htmlDoc;
  } else if (entry.previewUrl) {
    ensureHtmlPreviewDoc(entry)
      .then((text) => {
        if (!modal.isConnected) return;
        modal.querySelector('#acHtmlFsLoading')?.remove();
        if (frame) frame.srcdoc = text;
      })
      .catch(() => {
        if (!modal.isConnected) return;
        const l = modal.querySelector('#acHtmlFsLoading');
        if (l) l.textContent = 'HTML 预览加载失败，请重试或直接下载文件';
      });
  }
  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    modal.remove();
  };
  const onKey = (ev) => {
    if (ev.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey, true);
  modal.addEventListener('click', (ev) => {
    if (ev.target === modal) close();
  });
  modal.querySelector('#acHtmlFsClose')?.addEventListener('click', close);
  modal.querySelector('#acHtmlFsNewTab')?.addEventListener('click', async () => {
    try {
      await openHtmlPreviewEntryInNewTab(entry);
    } catch {
      toast('打开 HTML 预览失败，请稍后重试', 'warn');
    }
  });
}

function hydrateHtmlPreviewCards(scopeEl) {
  if (!scopeEl) return;
  scopeEl.querySelectorAll('iframe[data-html-frame]').forEach((frame) => {
    const key = frame.getAttribute('data-html-frame') || '';
    const entry = htmlPreviewRegistry.get(key);
    if (!entry) return;
    const card = frame.closest('[data-html-preview-card]');
    if (entry.htmlDoc) {
      if (frame.dataset.hydratedKey !== key) {
        frame.dataset.hydratedKey = key;
        frame.srcdoc = entry.htmlDoc;
      }
      card?.querySelector('[data-html-loading]')?.remove();
    } else if (entry.previewUrl && frame.dataset.fetchingKey !== key) {
      frame.dataset.fetchingKey = key;
      ensureHtmlPreviewDoc(entry)
        .then((text) => {
          if (!frame.isConnected) return;
          frame.dataset.hydratedKey = key;
          frame.srcdoc = text;
          card?.querySelector('[data-html-loading]')?.remove();
        })
        .catch(() => {
          if (!frame.isConnected) return;
          frame.dataset.fetchingKey = '';
          const loader = card?.querySelector('[data-html-loading]');
          if (loader) {
            loader.textContent = 'HTML 预览加载失败，请点击「下载 HTML」或刷新重试';
          }
        });
    }
  });

  scopeEl.querySelectorAll('[data-html-vp]').forEach((btn) => {
    if (btn.dataset.htmlBound) return;
    btn.dataset.htmlBound = '1';
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-html-vp') || '';
      const mode = btn.getAttribute('data-vp-mode') === 'mobile' ? 'mobile' : 'desktop';
      htmlPreviewViewportMode.set(key, mode);
      const card = btn.closest('[data-html-preview-card]');
      const stage = card?.querySelector('[data-html-stage]');
      if (stage) {
        stage.classList.toggle('is-mobile', mode === 'mobile');
        stage.classList.toggle('is-desktop', mode === 'desktop');
      }
      card?.querySelectorAll('[data-html-vp]').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-vp-mode') === mode);
      });
    });
  });

  scopeEl.querySelectorAll('[data-html-copy]').forEach((btn) => {
    if (btn.dataset.htmlBound) return;
    btn.dataset.htmlBound = '1';
    btn.addEventListener('click', async () => {
      const entry = htmlPreviewRegistry.get(btn.getAttribute('data-html-copy') || '');
      if (!entry) return;
      try {
        const htmlDoc = entry.htmlDoc || (await ensureHtmlPreviewDoc(entry));
        if (!htmlDoc) return;
        await navigator.clipboard.writeText(htmlDoc);
        const orig = btn.textContent;
        btn.textContent = '已复制 ✓';
        setTimeout(() => { btn.textContent = orig; }, 1600);
      } catch {
        toast('复制失败，请手动在「新标签」或「下载 HTML」中查看源码', 'warn');
      }
    });
  });

  scopeEl.querySelectorAll('[data-html-fullscreen]').forEach((btn) => {
    if (btn.dataset.htmlBound) return;
    btn.dataset.htmlBound = '1';
    btn.addEventListener('click', () => {
      openHtmlPreviewFullscreen(btn.getAttribute('data-html-fullscreen') || '');
    });
  });

  scopeEl.querySelectorAll('[data-html-newtab]').forEach((btn) => {
    if (btn.dataset.htmlBound) return;
    btn.dataset.htmlBound = '1';
    btn.addEventListener('click', async () => {
      const entry = htmlPreviewRegistry.get(btn.getAttribute('data-html-newtab') || '');
      if (!entry) return;
      try {
        await openHtmlPreviewEntryInNewTab(entry);
      } catch {
        toast('打开 HTML 预览失败，请稍后重试', 'warn');
      }
    });
  });

  scopeEl.querySelectorAll('[data-html-collapse]').forEach((btn) => {
    if (btn.dataset.htmlBound) return;
    btn.dataset.htmlBound = '1';
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-html-collapse') || '';
      const card = btn.closest('[data-html-preview-card]');
      if (!card) return;
      const willCollapse = !card.classList.contains('is-collapsed');
      card.classList.toggle('is-collapsed', willCollapse);
      if (willCollapse) htmlPreviewCollapsedKeys.add(key);
      else htmlPreviewCollapsedKeys.delete(key);
      btn.textContent = willCollapse ? '展开' : '收起';
    });
  });
}

const DOT_REPORT_SOURCE_LABELS = Object.freeze({
  infra: '基础设施',
  gmail: '重要邮件',
  ledger: '记账动态',
  notes: '随手记',
  chat: '对话跟进',
  open_loop: '待跟进',
  proposal: '待确认提案',
  schedule: '定时巡检',
  briefing: '每日简报',
  system: '系统感知',
});

const DOT_REPORT_LABEL_TO_SOURCE = Object.freeze({
  基础设施: 'infra',
  网络与服务: 'infra',
  重要邮件: 'gmail',
  邮件: 'gmail',
  记账动态: 'ledger',
  财务记账: 'ledger',
  随手记: 'notes',
  对话跟进: 'chat',
  待跟进: 'open_loop',
  待跟进事项: 'open_loop',
  待确认提案: 'proposal',
  定时巡检: 'schedule',
  定时汇报: 'schedule',
  定时任务: 'schedule',
  每日简报: 'briefing',
  每日早报: 'briefing',
  每日晚报: 'briefing',
  主动感知: 'system',
  系统感知: 'system',
});

const DOT_REPORT_SEVERITY_META = Object.freeze({
  high: { label: '高危告警', rank: 4 },
  medium: { label: '重点关注', rank: 3 },
  low: { label: '轻度提醒', rank: 2 },
  info: { label: '动态简报', rank: 1 },
  ok: { label: '运行正常', rank: 0 },
});

const DOT_REPORT_ICONS = Object.freeze({
  shieldAlert: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
  bell: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>`,
  sunrise: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v8"/><path d="m4.93 10.93 1.41 1.41"/><path d="M2 18h2"/><path d="M20 18h2"/><path d="m19.07 10.93-1.41 1.41"/><path d="M22 22H2"/><path d="m8 6 4-4 4 4"/><path d="M16 18a4 4 0 0 0-8 0"/></svg>`,
  moon: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`,
  mail: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>`,
  calendarClock: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h5"/><circle cx="16" cy="16" r="6"/><path d="M16 14v2.2l1.6 1"/></svg>`,
  newspaper: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2"/><path d="M18 14h-8"/><path d="M15 18h-5"/><path d="M10 6h8v4h-8V6Z"/></svg>`,
  checkCircle: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`,
  wallet: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/></svg>`,
  chevron: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`,
});

function formatDotLocalTime(raw, { withSeconds = false } = {}) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?$/.test(s)) {
    return withSeconds ? s : s.slice(0, 11);
  }
  const ms = typeof raw === 'number' ? raw : Date.parse(s);
  if (!Number.isFinite(ms)) return s;
  const d = new Date(ms);
  try {
    const fmt = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      ...(withSeconds ? { second: '2-digit' } : {}),
      hour12: false,
    });
    const parts = Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
    const hh = parts.hour === '24' ? '00' : parts.hour;
    return withSeconds
      ? `${parts.month}-${parts.day} ${hh}:${parts.minute}:${parts.second}`
      : `${parts.month}-${parts.day} ${hh}:${parts.minute}`;
  } catch {
    const pad = (n) => String(n).padStart(2, '0');
    const base = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return withSeconds ? `${base}:${pad(d.getSeconds())}` : base;
  }
}

function normalizeDotSeverity(raw, fallback = 'info') {
  const k = String(raw || '').trim().toLowerCase();
  if (!k) return fallback;
  if (['high', 'critical', 'danger', 'error', 'err', 'fatal', 'urgent', 'p0', 'p1'].includes(k)) return 'high';
  if (['medium', 'warn', 'warning', 'important', 'p2'].includes(k)) return 'medium';
  if (['low', 'minor', 'p3'].includes(k)) return 'low';
  if (['ok', 'healthy', 'normal', 'recovered', 'resolved', 'success', 'pass'].includes(k)) return 'ok';
  if (['info', 'notice', 'digest', 'briefing'].includes(k)) return 'info';
  return fallback;
}

function inferDotSeverityFromText(text, fallback = 'info') {
  const s = String(text || '');
  const low = s.toLowerCase();
  if (
    /(?:\b(?:50[0-4]|52\d)\b|danger|critical|fatal|oom|高危|严重|故障|宕机|失联|不可达|离线|磁盘满|证书过期|服务中断|执行失败|报错)/i.test(
      low
    )
  ) {
    return 'high';
  }
  if (
    /(?:\b(?:40[1348]|429)\b|warn(?:ing)?|timeout|timed?\s*out|超时|警告|异常|偏高|慢查询|延迟|波动|到期|待处理|注意)/i.test(
      low
    )
  ) {
    return 'medium';
  }
  if (/(?:全部正常|一切正常|均正常|运行正常|健康良好|已恢复|无异常|0\s*异常|巡检通过|全部通过)/i.test(low)) {
    return 'ok';
  }
  return fallback;
}

function resolveDotSourceKey(sourceRaw, labelRaw = '') {
  const s = String(sourceRaw || '').trim().toLowerCase();
  if (s && DOT_REPORT_SOURCE_LABELS[s]) return s;
  const lbl = String(labelRaw || '').trim();
  if (lbl && DOT_REPORT_LABEL_TO_SOURCE[lbl]) return DOT_REPORT_LABEL_TO_SOURCE[lbl];
  if (lbl.includes('基础设施') || lbl.includes('网络') || lbl.includes('服务')) return 'infra';
  if (lbl.includes('邮件') || lbl.includes('gmail')) return 'gmail';
  if (lbl.includes('记账') || lbl.includes('账单')) return 'ledger';
  if (lbl.includes('随手记') || lbl.includes('笔记')) return 'notes';
  if (lbl.includes('待跟进')) return 'open_loop';
  if (lbl.includes('提案')) return 'proposal';
  if (lbl.includes('定时') || lbl.includes('巡检')) return 'schedule';
  if (lbl.includes('早报') || lbl.includes('晚报') || lbl.includes('简报')) return 'briefing';
  return s || 'system';
}

function mapDotSourceLabel(sourceKey, fallbackLabel = '') {
  const cleanFb = String(fallbackLabel || '').trim();
  if (cleanFb) return cleanFb;
  const key = String(sourceKey || '').trim().toLowerCase();
  return DOT_REPORT_SOURCE_LABELS[key] || '主动感知';
}

function cleanDotReportTitle(rawTitle) {
  let t = String(rawTitle || '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  t = t.replace(/^#{1,6}\s+/, '').trim();
  t = t.replace(/^(?:[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F\u200D]+\s*)+/u, '').trim();
  t = t.replace(/^\*\*([\s\S]+)\*\*$/, '$1').trim();
  // Strip duplicate trailing "· <domain>" / "- <domain>" / "| <domain>" when already present earlier
  for (let i = 0; i < 3; i += 1) {
    const m = t.match(/^(.+?)\s*[·•|—–-]\s*([^\s·•|—–-][^\n·•|—–-]{1,64})$/);
    if (!m) break;
    const head = m[1].trim();
    const tail = m[2].trim();
    if (tail && head.toLowerCase().includes(tail.toLowerCase())) {
      t = head;
      continue;
    }
    break;
  }
  t = t.replace(/[\s·•—–:-]+$/, '').trim();
  return t;
}

function extractDotTargetAndChannel(text) {
  const s = String(text || '');
  let channel = '';
  let tagLevel = '';
  const tagRegex = /\[([a-zA-Z0-9_-]{2,28})(?:\/([a-zA-Z0-9_-]{1,20}))?\]/g;
  let tm;
  while ((tm = tagRegex.exec(s)) !== null) {
    const left = String(tm[1] || '').trim();
    const right = String(tm[2] || '').trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(left)) continue;
    const leftLow = left.toLowerCase();
    if (['infra', 'gmail', 'ledger', 'notes', 'chat', 'open_loop', 'system', 'briefing', 'schedule'].includes(leftLow) && !right) {
      continue;
    }
    if (!channel) {
      channel = left;
      if (right) tagLevel = right.toLowerCase();
      break;
    }
  }

  let target = '';
  const domainRe = /\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,16})(?::\d{1,5})?\b/gi;
  let dm;
  while ((dm = domainRe.exec(s)) !== null) {
    const cand = dm[1].toLowerCase();
    if (/\.(?:js|mjs|cjs|ts|css|html|json|md|yml|yaml|png|jpg|svg|pdf|db|log|txt)$/i.test(cand)) continue;
    target = cand;
    break;
  }
  if (!target) {
    const ipMatch = s.match(/\b((?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?::\d{1,5})?)\b/);
    if (ipMatch) target = ipMatch[1];
  }

  const httpMatch =
    s.match(/(?:http|status|code|返回|状态码|触发|错误)\s*[:：]?\s*([45]\d{2})\b/i) ||
    s.match(/\b(50[0-4]|52\d|40[1348]|429)\b/);
  const httpStatus = httpMatch ? httpMatch[1] : '';

  return { target, channel, tagLevel, httpStatus };
}

function parseRawDotLogLine(rawLine) {
  const line = String(rawLine || '').trim();
  if (!line) return null;
  let rest = line;
  let iso = '';
  let time = '';
  let tag = '';
  let channel = '';
  let tagLevel = '';

  const isoBracket = rest.match(/^\[(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?)\]\s*(.*)$/);
  const isoPlain = !isoBracket
    ? rest.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?)\s+(.*)$/)
    : null;
  if (isoBracket) {
    iso = isoBracket[1];
    time = formatDotLocalTime(iso, { withSeconds: true });
    rest = isoBracket[2].trim();
  } else if (isoPlain) {
    iso = isoPlain[1];
    time = formatDotLocalTime(iso, { withSeconds: true });
    rest = isoPlain[2].trim();
  }

  const tagMatch = rest.match(/^\[([a-zA-Z0-9_.-]{2,32}(?:\/[a-zA-Z0-9_.-]{1,20})?)\]\s*(.*)$/);
  if (tagMatch) {
    tag = tagMatch[1];
    rest = tagMatch[2].trim();
    const parts = tag.split('/');
    channel = parts[0] || '';
    tagLevel = (parts[1] || '').toLowerCase();
  }

  if (!iso && !tag) return null;
  // Require either an ISO timestamp or a channel/level slash tag so normal markdown/checklist lines aren't misclassified
  if (!iso && !tag.includes('/')) return null;

  return {
    iso,
    time,
    tag,
    channel,
    tagLevel,
    text: rest || line,
  };
}

function dedupeDotRawLogs(entries) {
  const arr = Array.isArray(entries) ? entries : [];
  const groups = new Map();
  let totalCount = 0;
  let latestIso = '';
  let latestMs = 0;
  let earliestIso = '';
  let earliestMs = Infinity;
  let foundChannel = '';
  let foundTagLevel = '';

  for (const item of arr) {
    if (!item) continue;
    let iso = '';
    let time = '';
    let tag = '';
    let text = '';
    let cnt = 1;
    let ch = '';
    let lvl = '';

    if (typeof item === 'string') {
      const parsed = parseRawDotLogLine(item);
      if (parsed) {
        iso = parsed.iso;
        time = parsed.time;
        tag = parsed.tag;
        text = parsed.text;
        ch = parsed.channel;
        lvl = parsed.tagLevel;
      } else {
        text = item.trim();
      }
    } else if (typeof item === 'object') {
      const rawTime = String(item.time || item.occurredAt || item.timestamp || '').trim();
      const rawText = String(item.text || item.message || item.summary || '').trim();
      const rawTag = String(item.tag || '').trim();
      cnt = Math.max(1, Number.parseInt(String(item.count ?? 1), 10) || 1);

      const embedded = parseRawDotLogLine(rawText);
      if (rawTime) {
        if (/^\d{4}-\d{2}-\d{2}[T ]/.test(rawTime)) {
          iso = rawTime;
          time = formatDotLocalTime(rawTime, { withSeconds: true });
        } else {
          time = rawTime;
        }
      } else if (embedded?.iso) {
        iso = embedded.iso;
        time = embedded.time;
      }

      tag = rawTag || embedded?.tag || '';
      text = embedded && !rawTag ? embedded.text : embedded && rawTag === embedded.tag ? embedded.text : rawText;
      if (tag.includes('/')) {
        const parts = tag.split('/');
        ch = parts[0] || '';
        lvl = (parts[1] || '').toLowerCase();
      } else if (tag) {
        ch = tag;
      }
    }

    const cleanText = String(text || '').replace(/\s+/g, ' ').trim();
    if (!cleanText && !tag) continue;
    totalCount += cnt;

    if (ch && !foundChannel) foundChannel = ch;
    if (lvl && !foundTagLevel) foundTagLevel = lvl;

    if (iso) {
      const ms = Date.parse(iso);
      if (Number.isFinite(ms)) {
        if (ms > latestMs) {
          latestMs = ms;
          latestIso = iso;
        }
        if (ms < earliestMs) {
          earliestMs = ms;
          earliestIso = iso;
        }
      }
    }

    const key = `${tag.toLowerCase()}||${cleanText.toLowerCase()}`;
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, {
        time,
        tag,
        text: cleanText,
        count: cnt,
        _isoMs: iso ? Date.parse(iso) || 0 : 0,
      });
    } else {
      existing.count += cnt;
      const ms = iso ? Date.parse(iso) || 0 : 0;
      if (ms > existing._isoMs && time) {
        existing.time = time;
        existing._isoMs = ms;
      }
    }
  }

  const logs = Array.from(groups.values()).map(({ time, tag, text, count }) => ({
    time,
    tag,
    text,
    count,
  }));

  return {
    logs,
    totalCount,
    latestIso,
    earliestIso,
    channel: foundChannel,
    tagLevel: foundTagLevel,
  };
}

function buildDotSuggestedActions(report) {
  const kind = report.kind || 'alert_brief';
  const source = report.source || 'system';
  const target = report.target || '';
  const shortTitle = String(report.title || '这件事').slice(0, 36);
  const itemCount = Array.isArray(report.items) ? report.items.length : 0;

  if (kind === 'dnd_wakeup_flush') {
    return [
      {
        label: '逐条排查异常',
        prompt: `帮我逐条检查刚才早安补送里的 ${itemCount || '这些'} 条夜间动态，看看哪些现在还需要处理`,
      },
      {
        label: '检查是否都已恢复',
        prompt: '帮我确认昨晚免打扰期间暂存的这些告警目前是否都已恢复正常',
      },
      {
        label: '按优先级排序处理',
        prompt: '把昨晚补送的这些动态按紧急程度排序，告诉我最先该处理哪一件',
      },
    ];
  }

  if (kind === 'daily_briefing') {
    return [
      {
        label: '聚焦最紧急事项',
        prompt: `帮我挑出这份「${shortTitle}」里最需要立刻处理的 1~3 件事并说明理由`,
      },
      {
        label: '生成行动清单',
        prompt: `根据这份「${shortTitle}」，帮我整理一份今天可直接执行的优先行动清单`,
      },
      {
        label: '深入展开某一项',
        prompt: `针对「${shortTitle}」里提到的异常或待办项，帮我逐项展开详细背景和建议`,
      },
    ];
  }

  if (kind === 'schedule_report') {
    if (report.severity === 'high' || report.severity === 'medium') {
      return [
        {
          label: '排查异常根因',
          prompt: `帮我深入排查这次「${shortTitle}」中发现的异常项，定位根本原因`,
        },
        {
          label: '复查当前状态',
          prompt: `帮我立刻复查一次「${shortTitle}」涉及的服务和指标，看看现在是否恢复`,
        },
        {
          label: '给出修复建议',
          prompt: `针对这次「${shortTitle}」的结果，给出具体可落地的处理与优化建议`,
        },
      ];
    }
    return [
      {
        label: '展开细节指标',
        prompt: `帮我补充「${shortTitle}」背后的关键指标和历史对比趋势`,
      },
      {
        label: '检查潜在风险',
        prompt: `基于「${shortTitle}」的巡检结果，看看有没有需要提前预防的隐患`,
      },
    ];
  }

  if (kind === 'open_loop_due' || source === 'open_loop') {
    return [
      {
        label: '拆解推进步骤',
        prompt: `帮我把待跟进事项「${shortTitle}」拆解成可直接执行的下一步清单`,
      },
      {
        label: '延后提醒时间',
        prompt: `帮我把「${shortTitle}」的提醒延后到明天再跟进`,
      },
    ];
  }

  if (source === 'infra' || target) {
    const scope = target ? ` ${target} ` : '';
    return [
      {
        label: '排查根因',
        prompt: `帮我排查${scope}这次「${shortTitle}」的根本原因，并核对上游服务与日志`,
      },
      {
        label: '检查当前是否恢复',
        prompt: `帮我检查${scope || '相关服务'}当前是否已经恢复正常，响应状态怎么样？`,
      },
      {
        label: '给出处理建议',
        prompt: `针对${scope}这次「${shortTitle}」，给出可落地的修复与防复发建议`,
      },
    ];
  }

  if (source === 'gmail') {
    return [
      {
        label: '提炼邮件要点',
        prompt: `帮我提炼这封关于「${shortTitle}」的邮件核心要点和需要配合的动作`,
      },
      {
        label: '起草回复',
        prompt: `帮我针对「${shortTitle}」起草一封简洁得体的回复`,
      },
      {
        label: '记入待跟进',
        prompt: `把「${shortTitle}」记为一条待跟进事项并安排提醒`,
      },
    ];
  }

  return [
    {
      label: '深入排查原因',
      prompt: `帮我深入分析一下「${shortTitle}」的详细原因和影响范围`,
    },
    {
      label: '给出处理建议',
      prompt: `针对「${shortTitle}」，请给出具体的下一步处理建议`,
    },
  ];
}

function isDotReportCandidate(m) {
  if (!m || typeof m !== 'object') return false;
  if (m.senderType === 'user') return false;
  const st = String(m.status || '').toLowerCase();
  if (st === 'running' || st === 'queued') return false;
  const meta = m.meta && typeof m.meta === 'object' ? m.meta : {};
  if (meta.dotReport && typeof meta.dotReport === 'object') return true;
  const routeMode = String(m.routeMode || '').toLowerCase();
  if (routeMode === 'notification_brief' || routeMode === 'schedule' || routeMode === 'schedule_run') return true;
  if (meta.notificationKey || meta.proactive === true || meta.briefingId || meta.scheduleId || meta.scheduleRunId) {
    return true;
  }
  const metaKind = String(meta.kind || '').toLowerCase();
  if (['dnd_wakeup_flush', 'daily_briefing', 'schedule_report', 'open_loop_due', 'alert_brief', 'proactive_alert'].includes(metaKind)) {
    return true;
  }
  const content = String(m.content || '').trim();
  if (!content) return false;
  if (
    /^(?:#{1,4}\s*🔔|【(?:主动提醒|早安补送|定时巡检|定时汇报|每日早报|每日晚报|巡检汇报|系统告警|待跟进到期提醒|简报))/.test(
      content
    )
  ) {
    return true;
  }
  if (
    /\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\]\s*\[[^\]]+\]/.test(content) &&
    /(?:来源|触发原因|事件详情|聚合次数)\s*[：:]/.test(content)
  ) {
    return true;
  }
  return false;
}

function stripLeadingReportHeaderForBody(rawText, titleHint = '') {
  const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n');
  let startIdx = 0;
  while (startIdx < lines.length && !lines[startIdx].trim()) startIdx += 1;
  if (startIdx < lines.length) {
    const first = lines[startIdx].trim();
    if (/^(?:#{1,4}\s+|【[^】]+】\s*$)/.test(first)) {
      startIdx += 1;
    } else if (titleHint && cleanDotReportTitle(first).toLowerCase() === cleanDotReportTitle(titleHint).toLowerCase()) {
      startIdx += 1;
    }
  }
  while (startIdx < lines.length && !lines[startIdx].trim()) startIdx += 1;
  return lines.slice(startIdx).join('\n').trim();
}

function extractRawLogsFromMarkdownBody(rawBody) {
  const lines = String(rawBody || '').replace(/\r\n?/g, '\n').split('\n');
  const rawLogLines = [];
  const keptLines = [];
  let inCodeFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      keptLines.push(line);
      continue;
    }
    if (!inCodeFence && parseRawDotLogLine(trimmed)) {
      rawLogLines.push(trimmed);
    } else {
      keptLines.push(line);
    }
  }
  return {
    rawLogLines,
    cleanedBody: keptLines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
  };
}

function convertBriefingSectionsToMarkdown(sections) {
  if (!Array.isArray(sections) || sections.length === 0) return '';
  const blocks = [];
  for (const sec of sections) {
    if (!sec) continue;
    if (typeof sec === 'string') {
      blocks.push(sec.trim());
      continue;
    }
    const heading = String(sec.heading || sec.title || sec.label || '').trim();
    const body = String(sec.content || sec.summary || sec.body || '').trim();
    const bullets = Array.isArray(sec.bullets)
      ? sec.bullets
      : Array.isArray(sec.items)
        ? sec.items.map((it) => (typeof it === 'string' ? it : it?.title || it?.text || it?.summary || ''))
        : [];
    const lines = [];
    if (heading) lines.push(`#### ${heading}`);
    if (body) lines.push(body);
    for (const b of bullets) {
      const cleanB = String(b || '').trim();
      if (cleanB) lines.push(`- ${cleanB}`);
    }
    if (lines.length) blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n').trim();
}

export function resolveDotReport(m) {
  if (!isDotReportCandidate(m)) return null;
  const meta = m.meta && typeof m.meta === 'object' ? m.meta : {};
  const rawContent = String(m.content || '').replace(/\r\n?/g, '\n').trim();

  // Path 1: Structured backend meta.dotReport
  if (meta.dotReport && typeof meta.dotReport === 'object') {
    const src = meta.dotReport;
    const kind = String(src.kind || meta.kind || (m.routeMode === 'schedule' ? 'schedule_report' : 'alert_brief')).trim();
    const sourceKey = resolveDotSourceKey(src.source || meta.source, src.sourceLabel);
    const sourceLabel = mapDotSourceLabel(sourceKey, src.sourceLabel);
    const rawTitle = String(src.title || '').trim() || (kind === 'dnd_wakeup_flush' ? '早安补送 · 夜间动态汇总' : sourceLabel);
    const title = cleanDotReportTitle(rawTitle) || rawTitle;

    const deduped = dedupeDotRawLogs(src.rawLogs);
    const fallbackTargetInfo = extractDotTargetAndChannel(`${title} ${src.headline || ''} ${src.target || ''}`);
    const target = String(src.target || fallbackTargetInfo.target || '').trim();
    const channel = String(src.channel || deduped.channel || fallbackTargetInfo.channel || '').trim();
    const occurredAt = String(src.occurredAt || deduped.latestIso || m.createdAt || '').trim();
    const occurredAtLocal =
      String(src.occurredAtLocal || '').trim() || formatDotLocalTime(occurredAt || m.createdAt, { withSeconds: false });
    const occurrenceCount = Math.max(
      1,
      Number.parseInt(String(src.occurrenceCount ?? deduped.totalCount ?? meta.occurrenceCount ?? 1), 10) || 1
    );
    const dndDeferred = Boolean(src.dndDeferred || kind === 'dnd_wakeup_flush' || /夜间免打扰|免打扰暂存/.test(String(src.reason || '')));
    const cleanReason = String(src.reason || '')
      .replace(/[（(][^）)]*夜间免打扰[^）)]*[）)]/g, '')
      .trim();
    const severity = normalizeDotSeverity(
      src.severity || deduped.tagLevel || meta.severity,
      inferDotSeverityFromText(`${title} ${src.headline || ''} ${cleanReason}`, kind === 'daily_briefing' ? 'info' : 'medium')
    );

    const items = Array.isArray(src.items)
      ? src.items
          .filter(Boolean)
          .map((it) => {
            const itSource = resolveDotSourceKey(it.source, it.sourceLabel);
            const itTimeRaw = String(it.time || it.occurredAt || '').trim();
            return {
              source: itSource,
              sourceLabel: mapDotSourceLabel(itSource, it.sourceLabel),
              title: cleanDotReportTitle(it.title || it.summary || ''),
              time: /^\d{4}-\d{2}-\d{2}[T ]/.test(itTimeRaw) ? formatDotLocalTime(itTimeRaw) : itTimeRaw,
              count: Math.max(1, Number.parseInt(String(it.count ?? 1), 10) || 1),
              severity: normalizeDotSeverity(it.severity, inferDotSeverityFromText(it.title || '', 'info')),
            };
          })
          .filter((it) => it.title)
      : [];

    let facts = Array.isArray(src.facts)
      ? src.facts
          .filter((f) => f && String(f.label || '').trim() && String(f.value ?? '').trim())
          .map((f) => ({ label: String(f.label).trim(), value: String(f.value).trim() }))
      : [];

    if (facts.length === 0) {
      if (target) facts.push({ label: '影响对象', value: target });
      if (occurredAtLocal) facts.push({ label: '发生时间', value: occurredAtLocal });
      if (occurrenceCount > 1 || kind === 'alert_brief') {
        facts.push({ label: '触发频次', value: occurrenceCount > 1 ? `共 ${occurrenceCount} 次` : '1 次' });
      }
      facts.push({ label: '来源', value: channel ? `${sourceLabel} · ${channel}` : sourceLabel });
    }
    facts = facts.slice(0, 4);

    let bodyMarkdown = String(src.bodyMarkdown || '').trim();
    if (!bodyMarkdown && Array.isArray(src.sections) && src.sections.length > 0) {
      bodyMarkdown = convertBriefingSectionsToMarkdown(src.sections);
    }
    if (!bodyMarkdown && (kind === 'daily_briefing' || kind === 'schedule_report') && items.length === 0 && rawContent) {
      const strippedBody = stripLeadingReportHeaderForBody(rawContent, title);
      const { cleanedBody } = extractRawLogsFromMarkdownBody(strippedBody);
      if (cleanedBody && cleanedBody !== String(src.headline || '').trim()) {
        bodyMarkdown = cleanedBody;
      }
    }

    const report = {
      kind,
      severity,
      source: sourceKey,
      sourceLabel,
      channel,
      title,
      headline: String(src.headline || '').trim(),
      bodyMarkdown,
      target,
      occurredAt,
      occurredAtLocal,
      occurrenceCount,
      dndDeferred,
      reason: cleanReason,
      facts,
      items,
      rawLogs: deduped.logs,
      closingNote: String(src.closingNote || '').trim(),
      suggestedActions: [],
    };

    const rawActions = Array.isArray(src.suggestedActions)
      ? src.suggestedActions
          .filter((a) => a && String(a.label || '').trim() && String(a.prompt || '').trim())
          .map((a) => ({ label: String(a.label).trim(), prompt: String(a.prompt).trim() }))
      : [];
    report.suggestedActions = rawActions.length > 0 ? rawActions.slice(0, 4) : buildDotSuggestedActions(report);
    return report;
  }

  // Path 2: Legacy & Heuristic Auto-Upgrade
  const lines = rawContent.split('\n');
  const firstNonEmpty = (lines.find((l) => l.trim()) || '').trim();
  const routeMode = String(m.routeMode || '').toLowerCase();
  const metaKind = String(meta.kind || '').toLowerCase();

  // 2A. DND Wakeup Flush (【早安补送 ...】)
  if (metaKind === 'dnd_wakeup_flush' || /^【早安补送/.test(firstNonEmpty)) {
    const headerLine = firstNonEmpty.replace(/^【|】$/g, '').trim();
    const restLines = lines.slice(lines.findIndex((l) => l.trim() === firstNonEmpty) + 1);
    const rawLogCollector = [];
    const groupedItems = new Map();
    const sourceSet = new Set();
    let totalRawItems = 0;

    for (const ln of restLines) {
      const trimmed = ln.trim();
      if (!trimmed) continue;
      const numMatch = trimmed.match(/^\d+[.)、]\s*(.*)$/);
      const itemBody = numMatch ? numMatch[1].trim() : trimmed;
      let itSourceRaw = '';
      let remainder = itemBody;

      const srcTag = remainder.match(/^\[([a-zA-Z0-9_-]{2,20})\]\s*(.*)$/);
      if (srcTag && DOT_REPORT_SOURCE_LABELS[srcTag[1].toLowerCase()]) {
        itSourceRaw = srcTag[1].toLowerCase();
        remainder = srcTag[2].trim();
      }
      const parsedLog = parseRawDotLogLine(remainder);
      if (parsedLog) {
        rawLogCollector.push(remainder);
        remainder = parsedLog.text;
      }
      const itSource = resolveDotSourceKey(itSourceRaw || (parsedLog?.channel ? 'infra' : 'system'));
      const itSourceLabel = mapDotSourceLabel(itSource);
      sourceSet.add(itSourceLabel);
      const itTitle = cleanDotReportTitle(remainder) || remainder;
      const itSev = normalizeDotSeverity(parsedLog?.tagLevel, inferDotSeverityFromText(remainder, 'medium'));
      totalRawItems += 1;

      const gKey = `${itSource}||${itTitle.toLowerCase()}`;
      const existing = groupedItems.get(gKey);
      if (!existing) {
        groupedItems.set(gKey, {
          source: itSource,
          sourceLabel: itSourceLabel,
          title: itTitle,
          time: parsedLog?.time ? parsedLog.time.slice(0, 11) : '',
          count: 1,
          severity: itSev,
        });
      } else {
        existing.count += 1;
        if ((DOT_REPORT_SEVERITY_META[itSev]?.rank || 0) > (DOT_REPORT_SEVERITY_META[existing.severity]?.rank || 0)) {
          existing.severity = itSev;
        }
      }
    }

    const items = Array.from(groupedItems.values());
    const dedupedLogs = dedupeDotRawLogs(rawLogCollector);
    let topSev = 'info';
    for (const it of items) {
      if ((DOT_REPORT_SEVERITY_META[it.severity]?.rank || 0) > (DOT_REPORT_SEVERITY_META[topSev]?.rank || 0)) {
        topSev = it.severity;
      }
    }
    const localTime = formatDotLocalTime(m.createdAt);
    const sourcesText = Array.from(sourceSet).slice(0, 3).join('、') || '综合感知';
    const titleMatch = headerLine.match(/^早安补送\s*[·•—–-]?\s*(.*)$/);
    const title = titleMatch && titleMatch[1] ? `早安补送 · ${titleMatch[1].trim()}` : '早安补送 · 夜间重要动态汇总';

    const report = {
      kind: 'dnd_wakeup_flush',
      severity: topSev === 'info' ? 'medium' : topSev,
      source: 'system',
      sourceLabel: '早安补送',
      channel: dedupedLogs.channel || '',
      title,
      headline:
        totalRawItems > items.length
          ? `昨晚免打扰期间共暂存 ${totalRawItems} 条重要动态，已为你去重归纳为 ${items.length} 项重点，随时可以挑选继续排查。`
          : `昨晚免打扰期间共为你暂存了 ${items.length || totalRawItems} 条重要动态，已经整理就绪，可以挑关心的条目继续追问。`,
      bodyMarkdown: '',
      target: '',
      occurredAt: m.createdAt || '',
      occurredAtLocal: localTime,
      occurrenceCount: Math.max(1, totalRawItems),
      dndDeferred: true,
      reason: '夜间免打扰暂存后统一补送',
      facts: [
        {
          label: '暂存动态',
          value: totalRawItems > items.length ? `共 ${totalRawItems} 条（去重 ${items.length} 项）` : `共 ${items.length || totalRawItems} 条`,
        },
        { label: '涉及来源', value: sourcesText },
        ...(localTime ? [{ label: '送达时间', value: localTime }] : []),
      ],
      items,
      rawLogs: dedupedLogs.logs,
      closingNote: '',
      suggestedActions: [],
    };
    report.suggestedActions = buildDotSuggestedActions(report);
    return report;
  }

  // 2B. Daily Briefing (【每日早报 / 【每日晚报 / 【简报 / meta.briefingId)
  if (
    metaKind === 'daily_briefing' ||
    Boolean(meta.briefingId) ||
    /^【(?:每日早报|每日晚报|早报|晚报|简报)/.test(firstNonEmpty)
  ) {
    const isMorning = /早报|morning/i.test(`${firstNonEmpty} ${meta.briefingKind || ''}`);
    const isEvening = /晚报|evening/i.test(`${firstNonEmpty} ${meta.briefingKind || ''}`);
    const sourceLabel = isMorning ? '每日早报' : isEvening ? '每日晚报' : '每日简报';
    const rawHeader = /^【[^】]+】/.test(firstNonEmpty)
      ? firstNonEmpty.replace(/^【|】$/g, '').trim()
      : firstNonEmpty.replace(/^#{1,4}\s+/, '').trim();
    const title = cleanDotReportTitle(rawHeader) || sourceLabel;
    const strippedBody = stripLeadingReportHeaderForBody(rawContent, rawHeader);
    const { rawLogLines, cleanedBody } = extractRawLogsFromMarkdownBody(strippedBody);
    const dedupedLogs = dedupeDotRawLogs(rawLogLines);

    // Split lead paragraph if first block is a short conversational intro
    const blocks = cleanedBody ? cleanedBody.split(/\n{2,}/) : [];
    let headline = '';
    let bodyMarkdown = cleanedBody;
    if (blocks.length >= 2 && blocks[0].length <= 160 && !/^(?:#|[-*•]|\d+[.)]|>|```|\|)/.test(blocks[0].trim())) {
      headline = blocks[0].trim();
      bodyMarkdown = blocks.slice(1).join('\n\n').trim();
    } else if (!cleanedBody) {
      headline = `小黑已为你整理好本期${sourceLabel}。`;
    } else {
      headline = `小黑已为你汇总本期${sourceLabel}重点，你可以直接扫览下方内容或点击快捷操作进一步深挖。`;
    }

    const bulletCount = (cleanedBody.match(/(?:^|\n)\s*(?:[-*•]|\d+[.)])\s+\S/g) || []).length;
    const localTime = formatDotLocalTime(m.createdAt);
    const severity = normalizeDotSeverity(meta.severity, inferDotSeverityFromText(cleanedBody, 'info'));

    const report = {
      kind: 'daily_briefing',
      severity,
      source: 'briefing',
      sourceLabel,
      channel: dedupedLogs.channel || '',
      title,
      headline,
      bodyMarkdown,
      target: '',
      occurredAt: m.createdAt || '',
      occurredAtLocal: localTime,
      occurrenceCount: Math.max(1, dedupedLogs.totalCount || 1),
      dndDeferred: false,
      reason: '',
      facts: [
        ...(localTime ? [{ label: '生成时间', value: localTime }] : []),
        { label: '简报类型', value: sourceLabel },
        ...(bulletCount > 0 ? [{ label: '要点条目', value: `${bulletCount} 项` }] : []),
      ].slice(0, 4),
      items: [],
      rawLogs: dedupedLogs.logs,
      closingNote: '',
      suggestedActions: [],
    };
    report.suggestedActions = buildDotSuggestedActions(report);
    return report;
  }

  // 2C. Schedule Report (routeMode === 'schedule' / schedule_run / meta.scheduleId / 【定时巡检 / 【定时汇报 / 【巡检汇报)
  if (
    routeMode === 'schedule' ||
    routeMode === 'schedule_run' ||
    metaKind === 'schedule_report' ||
    Boolean(meta.scheduleId) ||
    Boolean(meta.scheduleRunId) ||
    /^【(?:定时巡检|定时汇报|巡检汇报)/.test(firstNonEmpty)
  ) {
    let title = '';
    const bracketTitle = firstNonEmpty.match(/^【([^】]+)】(.*)$/);
    if (bracketTitle) {
      title = cleanDotReportTitle(bracketTitle[1]);
    } else if (/^#{1,4}\s+/.test(firstNonEmpty)) {
      title = cleanDotReportTitle(firstNonEmpty);
    } else if (m.routeReason) {
      const rrMatch = String(m.routeReason).match(/定时计划[「《"']([^」》"']+)[」》"']/);
      title = rrMatch ? `定时巡检 · ${rrMatch[1]}` : cleanDotReportTitle(m.routeReason);
    }
    if (!title) title = '定时巡检汇报';

    // Handle single-line receipt like `【定时巡检回执 · xxx】已在本地调度引擎...`
    let strippedBody = rawContent;
    if (bracketTitle && bracketTitle[2].trim()) {
      strippedBody = [bracketTitle[2].trim(), ...lines.slice(1)].join('\n').trim();
    } else {
      strippedBody = stripLeadingReportHeaderForBody(rawContent, title);
    }

    const { rawLogLines, cleanedBody } = extractRawLogsFromMarkdownBody(strippedBody);
    const dedupedLogs = dedupeDotRawLogs(rawLogLines);
    const info = extractDotTargetAndChannel(`${title} ${cleanedBody}`);
    const severity = normalizeDotSeverity(
      meta.severity || dedupedLogs.tagLevel,
      inferDotSeverityFromText(`${title} ${cleanedBody}`, 'info')
    );

    const blocks = cleanedBody ? cleanedBody.split(/\n{2,}/) : [];
    let headline = '';
    let bodyMarkdown = cleanedBody;
    if (blocks.length === 1 && blocks[0].length <= 220 && !/^(?:#|[-*•]|\d+[.)]|>|```|\|)/.test(blocks[0].trim())) {
      headline = blocks[0].trim();
      bodyMarkdown = '';
    } else if (blocks.length >= 2 && blocks[0].length <= 180 && !/^(?:#|[-*•]|\d+[.)]|>|```|\|)/.test(blocks[0].trim())) {
      headline = blocks[0].trim();
      bodyMarkdown = blocks.slice(1).join('\n\n').trim();
    } else {
      headline =
        severity === 'high'
          ? '定时巡检发现了需要立即关注的高危异常，详细结论已整理在下方。'
          : severity === 'medium'
            ? '定时巡检已完成，发现部分需关注项，详细结果见下方报告。'
            : severity === 'ok'
              ? '定时巡检已完成，各项核心指标均处于健康状态。'
              : '定时任务已按计划执行完毕，汇报详情已为你整理如下。';
    }

    const localTime = formatDotLocalTime(dedupedLogs.latestIso || m.createdAt);
    const statusText =
      severity === 'high'
        ? '发现高危异常'
        : severity === 'medium'
          ? '存在关注项'
          : severity === 'ok'
            ? '运行正常'
            : '执行完成';

    const report = {
      kind: 'schedule_report',
      severity,
      source: 'schedule',
      sourceLabel: '定时巡检',
      channel: dedupedLogs.channel || info.channel || '',
      title,
      headline,
      bodyMarkdown,
      target: info.target || '',
      occurredAt: dedupedLogs.latestIso || m.createdAt || '',
      occurredAtLocal: localTime,
      occurrenceCount: Math.max(1, dedupedLogs.totalCount || 1),
      dndDeferred: false,
      reason: String(m.routeReason || '').trim(),
      facts: [
        ...(localTime ? [{ label: '执行时间', value: localTime }] : []),
        { label: '巡检结论', value: statusText },
        ...(info.target ? [{ label: '涉及对象', value: info.target }] : []),
        ...(dedupedLogs.totalCount > 1 ? [{ label: '原始记录', value: `${dedupedLogs.totalCount} 条` }] : []),
      ].slice(0, 4),
      items: [],
      rawLogs: dedupedLogs.logs,
      closingNote: '',
      suggestedActions: [],
    };
    report.suggestedActions = buildDotSuggestedActions(report);
    return report;
  }

  // 2D. Open Loop Due (【待跟进到期提醒】)
  if (metaKind === 'open_loop_due' || /^【待跟进到期提醒/.test(firstNonEmpty)) {
    const rest = lines.slice(lines.findIndex((l) => l.trim() === firstNonEmpty) + 1).map((l) => l.trim()).filter(Boolean);
    const loopTitle = cleanDotReportTitle(rest[0] || '待跟进事项到期');
    let detail = '';
    let closingNote = '';
    for (const ln of rest.slice(1)) {
      if (/^说明[：:]/.test(ln)) {
        detail = ln.replace(/^说明[：:]\s*/, '').trim();
      } else if (/你可以在右侧栏/.test(ln)) {
        closingNote = ln;
      } else if (!detail) {
        detail = ln;
      }
    }
    const localTime = formatDotLocalTime(m.createdAt);
    const report = {
      kind: 'open_loop_due',
      severity: 'medium',
      source: 'open_loop',
      sourceLabel: '待跟进',
      channel: '',
      title: loopTitle,
      headline: detail || `之前记下的「${loopTitle}」已经到提醒时间了，需要现在一起推进还是延后处理？`,
      bodyMarkdown: '',
      target: '',
      occurredAt: m.createdAt || '',
      occurredAtLocal: localTime,
      occurrenceCount: 1,
      dndDeferred: false,
      reason: '已到预定提醒时间',
      facts: [
        ...(localTime ? [{ label: '提醒时间', value: localTime }] : []),
        { label: '事项分类', value: '待跟进到期' },
      ],
      items: [],
      rawLogs: [],
      closingNote: closingNote || '也可以在右侧栏「记忆 → 待跟进」直接标记完成或延后。',
      suggestedActions: [],
    };
    report.suggestedActions = buildDotSuggestedActions(report);
    return report;
  }

  // 2E. Notification Brief & Proactive Alert (### 🔔 <title>, - **来源**：..., 【主动提醒 · ...】, etc.)
  const isProactiveTag = /^【(?:主动提醒|系统告警)/.test(firstNonEmpty);
  let title = '';
  let sourceLabelFromText = '';
  let reasonFromText = '';
  let countFromText = 0;
  let dndDeferred = /夜间免打扰|免打扰暂存/.test(rawContent);
  let closingNote = '';
  const rawLogLines = [];
  const summaryLines = [];
  let inDetails = false;

  if (isProactiveTag) {
    const head = firstNonEmpty.replace(/^【|】$/g, '').trim();
    const parts = head.split(/\s*[·•]\s*/).filter(Boolean);
    if (parts.length >= 2) {
      sourceLabelFromText = parts[1].trim();
    }
    const bodyLines = lines.slice(lines.findIndex((l) => l.trim() === firstNonEmpty) + 1);
    for (const ln of bodyLines) {
      const trimmed = ln.trim();
      if (!trimmed) continue;
      if (/^原因[：:]/.test(trimmed)) {
        reasonFromText = trimmed.replace(/^原因[：:]\s*/, '').trim();
        continue;
      }
      if (/^已为你准备好待确认提案/.test(trimmed)) {
        closingNote = trimmed.replace(/\*\*/g, '');
        continue;
      }
      if (parseRawDotLogLine(trimmed)) {
        rawLogLines.push(trimmed);
        continue;
      }
      summaryLines.push(trimmed);
    }
    title = cleanDotReportTitle(summaryLines[0] || head);
  } else {
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      if (!title && /^#{1,4}\s+/.test(trimmed)) {
        title = cleanDotReportTitle(trimmed);
        continue;
      }
      const srcMeta = trimmed.match(/^[-*•]?\s*\*\*来源\*\*\s*[：:]\s*(.+)$/) || trimmed.match(/^[-*•]?\s*来源\s*[：:]\s*(.+)$/);
      if (srcMeta) {
        sourceLabelFromText = srcMeta[1].trim();
        continue;
      }
      const rsnMeta =
        trimmed.match(/^[-*•]?\s*\*\*触发原因\*\*\s*[：:]\s*(.+)$/) ||
        trimmed.match(/^[-*•]?\s*(?:触发)?原因\s*[：:]\s*(.+)$/);
      if (rsnMeta) {
        reasonFromText = rsnMeta[1].trim();
        continue;
      }
      const cntMeta =
        trimmed.match(/^[-*•]?\s*\*\*聚合次数\*\*\s*[：:]\s*(.+)$/) ||
        trimmed.match(/^[-*•]?\s*聚合次数\s*[：:]\s*(.+)$/);
      if (cntMeta) {
        const num = cntMeta[1].match(/\d+/);
        if (num) countFromText = Number.parseInt(num[0], 10) || 0;
        continue;
      }
      if (/^\*\*事件详情\*\*$/.test(trimmed) || /^事件详情[：:]?$/.test(trimmed)) {
        inDetails = true;
        continue;
      }
      if (/^我已经把这件事的背景整理好了/.test(trimmed)) {
        closingNote = trimmed;
        continue;
      }
      if (parseRawDotLogLine(trimmed)) {
        rawLogLines.push(trimmed);
        continue;
      }
      if (inDetails || title) {
        summaryLines.push(trimmed);
      }
    }
  }

  const dedupedLogs = dedupeDotRawLogs(rawLogLines);
  const fullScanText = `${title} ${summaryLines.join(' ')} ${rawLogLines.join(' ')}`;
  const extracted = extractDotTargetAndChannel(fullScanText);
  const sourceKey = resolveDotSourceKey(meta.source, sourceLabelFromText);
  const sourceLabel = mapDotSourceLabel(sourceKey, sourceLabelFromText);
  const channel = dedupedLogs.channel || extracted.channel || '';
  const target = extracted.target || '';

  if (!title) {
    title = cleanDotReportTitle(summaryLines[0] || dedupedLogs.logs[0]?.text || sourceLabel);
  }
  if (/夜间免打扰|免打扰暂存/.test(reasonFromText)) {
    dndDeferred = true;
  }
  const cleanReason = reasonFromText
    .replace(/[（(][^）)]*夜间免打扰[^）)]*[）)]/g, '')
    .replace(/[（(][^）)]*免打扰[^）)]*[）)]/g, '')
    .trim();

  const scoreSeverity =
    typeof meta.score === 'number'
      ? meta.score >= 75
        ? 'high'
        : meta.score >= 50
          ? 'medium'
          : 'info'
      : '';
  const severity = normalizeDotSeverity(
    meta.severity || dedupedLogs.tagLevel || extracted.tagLevel || scoreSeverity,
    inferDotSeverityFromText(fullScanText, 'medium')
  );

  const occurrenceCount = Math.max(
    1,
    countFromText,
    Number.parseInt(String(meta.occurrenceCount ?? 0), 10) || 0,
    dedupedLogs.totalCount || 0
  );
  const occurredAt = dedupedLogs.latestIso || m.createdAt || '';
  const occurredAtLocal = formatDotLocalTime(occurredAt);

  // Build natural warm 1-2 sentence headline without repeating raw duplicate log lines
  const logTextSet = new Set(
    dedupedLogs.logs.map((l) => cleanDotReportTitle(l.text || '').toLowerCase()).filter(Boolean)
  );
  const distinctSummary = summaryLines
    .map((l) => l.replace(/^\[[^\]]+\]\s*/g, '').trim())
    .filter((l) => {
      if (!l) return false;
      const norm = cleanDotReportTitle(l).toLowerCase();
      return norm !== title.toLowerCase() && !logTextSet.has(norm);
    })
    .join(' ');

  let headline = '';
  if (distinctSummary && distinctSummary.length <= 200) {
    headline = distinctSummary;
  } else if (sourceKey === 'infra' || target) {
    const targetPhrase = target ? `${target} ` : '相关服务';
    const countPhrase = occurrenceCount > 1 ? `（累计记录 ${occurrenceCount} 次）` : '';
    const dndPhrase = dndDeferred ? '，因处于夜间免打扰时段已为你暂存并于今早补送' : '';
    const issueText = title
      .replace(new RegExp(target ? target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '^$', 'i'), '')
      .replace(/^[\s·•—–:-]+/, '')
      .trim();
    if (issueText && /^(?:触发|返回|出现|发生|超时|离线|失联|不可达|报错|告警|异常|响应)/.test(issueText)) {
      headline = `监测到 ${targetPhrase}${issueText}${countPhrase}${dndPhrase}。`;
    } else if (issueText) {
      headline = `监测到 ${targetPhrase}出现「${issueText}」${countPhrase}${dndPhrase}。`;
    } else {
      headline = `监测到 ${targetPhrase}出现运行异常${countPhrase}${dndPhrase}。`;
    }
  } else if (sourceKey === 'gmail') {
    headline = `收到一封值得关注的重要邮件：${title}${dndDeferred ? '（夜间免打扰期间已暂存，今早为你补送）' : ''}。`;
  } else {
    headline = `${title}${occurrenceCount > 1 ? `（累计记录 ${occurrenceCount} 次）` : ''}${dndDeferred ? '，夜间免打扰期间已为你暂存并补送' : ''}。`;
  }

  const facts = [];
  if (target) facts.push({ label: '影响对象', value: target });
  if (occurredAtLocal) facts.push({ label: '发生时间', value: occurredAtLocal });
  facts.push({ label: '触发频次', value: occurrenceCount > 1 ? `共 ${occurrenceCount} 次` : '1 次' });
  facts.push({ label: '告警来源', value: channel ? `${sourceLabel} · ${channel}` : sourceLabel });
  if (facts.length < 4 && cleanReason) {
    facts.push({ label: '触发原因', value: cleanReason });
  }

  // Preserve extra multi-section markdown body if summaryLines had rich markdown (tables/lists/code)
  const rawRemaining = summaryLines.join('\n');
  const hasRichMarkdown =
    summaryLines.length >= 3 && /(?:^|\n)(?:#{1,4}\s+|[-*•]\s+|\d+[.)]\s+|\|.+\||```)/.test(rawRemaining);

  const report = {
    kind: isProactiveTag ? 'proactive_alert' : 'alert_brief',
    severity,
    source: sourceKey,
    sourceLabel,
    channel,
    title,
    headline,
    bodyMarkdown: hasRichMarkdown ? rawRemaining : '',
    target,
    occurredAt,
    occurredAtLocal,
    occurrenceCount,
    dndDeferred,
    reason: cleanReason,
    facts: facts.slice(0, 4),
    items: [],
    rawLogs: dedupedLogs.logs,
    closingNote:
      closingNote ||
      (routeMode === 'notification_brief'
        ? '我已经把这件事的背景整理好了，杰可以直接点下方快捷操作，或在输入框继续追问。'
        : ''),
    suggestedActions: [],
  };
  report.suggestedActions = buildDotSuggestedActions(report);
  return report;
}

function pickDotReportIcon(report) {
  if (report.kind === 'dnd_wakeup_flush') return DOT_REPORT_ICONS.sunrise;
  if (report.kind === 'daily_briefing') {
    return /晚报/.test(report.sourceLabel || report.title) ? DOT_REPORT_ICONS.moon : DOT_REPORT_ICONS.sunrise;
  }
  if (report.kind === 'schedule_report') return DOT_REPORT_ICONS.calendarClock;
  if (report.kind === 'open_loop_due' || report.source === 'open_loop') return DOT_REPORT_ICONS.checkCircle;
  if (report.source === 'gmail') return DOT_REPORT_ICONS.mail;
  if (report.source === 'ledger') return DOT_REPORT_ICONS.wallet;
  if (report.severity === 'high') return DOT_REPORT_ICONS.shieldAlert;
  if (report.severity === 'ok') return DOT_REPORT_ICONS.checkCircle;
  return DOT_REPORT_ICONS.bell;
}

export function renderDotReportCardHtml(report, m, { roles: mdRoles = [] } = {}) {
  if (!report) return '';
  const sev = normalizeDotSeverity(report.severity, 'info');
  const kind = String(report.kind || 'alert_brief');
  const sevLabel =
    kind === 'dnd_wakeup_flush'
      ? '早安补送'
      : kind === 'daily_briefing'
        ? report.sourceLabel || '每日简报'
        : kind === 'schedule_report' && sev === 'info'
          ? '定时汇报'
          : DOT_REPORT_SEVERITY_META[sev]?.label || '动态简报';
  const showSourcePill = Boolean(report.sourceLabel) && report.sourceLabel !== sevLabel;
  const iconSvg = pickDotReportIcon(report);
  const facts = Array.isArray(report.facts) ? report.facts.slice(0, 4) : [];
  const items = Array.isArray(report.items) ? report.items : [];
  const rawLogs = Array.isArray(report.rawLogs) ? report.rawLogs : [];
  const suggestedActions = Array.isArray(report.suggestedActions) ? report.suggestedActions : [];
  const totalRawCount = rawLogs.reduce((sum, r) => sum + Math.max(1, Number(r?.count) || 1), 0);
  const rawLogsSummaryText =
    totalRawCount > rawLogs.length
      ? `查看原始监控记录 · 已去重合并 ${totalRawCount} 条`
      : `查看原始监控记录 · 共 ${totalRawCount} 条`;
  const reasonAlreadyInFacts =
    Boolean(report.reason) && facts.some((f) => String(f.value || '').includes(report.reason));
  const showReasonSub = Boolean(report.reason) && !reasonAlreadyInFacts && report.reason.length <= 48;

  return `
    <div class="ac-dot-report is-sev-${esc(sev)} is-kind-${esc(kind)}" data-dot-report-id="${esc(m?.id || '')}">
      <div class="ac-dot-rpt-head">
        <div class="ac-dot-rpt-head-main">
          <span class="ac-dot-rpt-icon is-sev-${esc(sev)}" aria-hidden="true">${iconSvg}</span>
          <div class="ac-dot-rpt-title-wrap">
            <div class="ac-dot-rpt-title">${esc(report.title || '动态简报')}</div>
            ${showReasonSub ? `<div class="ac-dot-rpt-sub">${esc(report.reason)}</div>` : ''}
          </div>
        </div>
        <div class="ac-dot-rpt-pills">
          <span class="ac-dot-rpt-pill is-sev-${esc(sev)}">${esc(sevLabel)}</span>
          ${showSourcePill ? `<span class="ac-dot-rpt-pill is-source">${esc(report.sourceLabel)}</span>` : ''}
          ${report.dndDeferred && kind !== 'dnd_wakeup_flush' ? `<span class="ac-dot-rpt-pill is-dnd">夜间免打扰补送</span>` : ''}
        </div>
      </div>
      ${report.headline ? `<div class="ac-dot-rpt-lead">${esc(report.headline)}</div>` : ''}
      ${
        facts.length > 0
          ? `
        <div class="ac-dot-rpt-facts is-cols-${Math.min(4, Math.max(2, facts.length))}">
          ${facts
            .map(
              (f) => `
            <div class="ac-dot-rpt-fact">
              <span class="ac-dot-rpt-fact-lbl">${esc(f.label)}</span>
              <span class="ac-dot-rpt-fact-val" title="${esc(f.value)}">${esc(f.value)}</span>
            </div>
          `
            )
            .join('')}
        </div>
      `
          : ''
      }
      ${
        items.length > 0
          ? `
        <div class="ac-dot-rpt-items">
          ${items
            .map(
              (it, idx) => `
            <div class="ac-dot-rpt-item is-sev-${esc(normalizeDotSeverity(it.severity, 'info'))}">
              <span class="ac-dot-rpt-item-idx">${idx + 1}</span>
              <div class="ac-dot-rpt-item-body">
                ${it.sourceLabel ? `<span class="ac-dot-rpt-item-src">${esc(it.sourceLabel)}</span>` : ''}
                <span class="ac-dot-rpt-item-title">${esc(it.title)}</span>
              </div>
              <div class="ac-dot-rpt-item-meta">
                ${it.time ? `<span class="ac-dot-rpt-item-time">${esc(it.time)}</span>` : ''}
                ${it.count > 1 ? `<span class="ac-dot-rpt-item-cnt">×${esc(String(it.count))}</span>` : ''}
              </div>
            </div>
          `
            )
            .join('')}
        </div>
      `
          : ''
      }
      ${
        report.bodyMarkdown
          ? `<div class="ac-dot-rpt-body ac-msg-text">${renderMarkdownLite(report.bodyMarkdown, { roles: mdRoles })}</div>`
          : ''
      }
      ${
        rawLogs.length > 0
          ? `
        <details class="ac-dot-rpt-logs">
          <summary class="ac-dot-rpt-logs-sum">
            <span class="ac-dot-rpt-logs-sum-left">
              <span class="ac-dot-rpt-logs-dot" aria-hidden="true"></span>
              <span>${esc(rawLogsSummaryText)}</span>
            </span>
            <span class="ac-dot-rpt-logs-chev" aria-hidden="true">${DOT_REPORT_ICONS.chevron}</span>
          </summary>
          <div class="ac-dot-rpt-logs-list">
            ${rawLogs
              .map(
                (log) => `
              <div class="ac-dot-rpt-log-row">
                ${log.time ? `<span class="ac-dot-rpt-log-time">[${esc(log.time)}]</span>` : ''}
                ${log.tag ? `<span class="ac-dot-rpt-log-tag">[${esc(log.tag)}]</span>` : ''}
                <span class="ac-dot-rpt-log-txt">${esc(log.text)}</span>
                ${log.count > 1 ? `<span class="ac-dot-rpt-log-cnt">×${esc(String(log.count))}</span>` : ''}
              </div>
            `
              )
              .join('')}
          </div>
        </details>
      `
          : ''
      }
      ${
        report.closingNote || suggestedActions.length > 0
          ? `
        <div class="ac-dot-rpt-foot">
          ${report.closingNote ? `<div class="ac-dot-rpt-note">${esc(report.closingNote)}</div>` : ''}
          ${
            suggestedActions.length > 0
              ? `
            <div class="ac-dot-rpt-actions">
              ${suggestedActions
                .map(
                  (act) => `
                <button
                  type="button"
                  class="ac-dot-rpt-act-btn"
                  data-dot-report-prompt="${esc(act.prompt)}"
                  data-dot-report-msg="${esc(m?.id || '')}"
                  title="${esc(act.prompt)}"
                >
                  <span>${esc(act.label)}</span>
                  <span class="ac-dot-rpt-act-arrow" aria-hidden="true">↗</span>
                </button>
              `
                )
                .join('')}
            </div>
          `
              : ''
          }
        </div>
      `
          : ''
      }
    </div>
  `;
}

export function renderMarkdownLite(raw, { roles: mdRoles = [] } = {}) {
  const text = String(raw || '').replace(/\r\n?/g, '\n');
  const roleLookup = Array.isArray(mdRoles) && mdRoles.length ? mdRoles : [];
  const findMentionRole = (token) => {
    if (!roleLookup.length || !token) return null;
    const low = String(token).trim().toLowerCase();
    return (
      roleLookup.find(
        (r) => String(r?.name || '').trim().toLowerCase() === low || String(r?.id || '').trim().toLowerCase() === low
      ) || null
    );
  };

  const renderInline = (src) => {
    const inlineParts = String(src || '').split(/(`[^`\n]+`)/g);
    return inlineParts
      .map((part) => {
        if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
          return `<code class="ac-inline-code">${esc(part.slice(1, -1))}</code>`;
        }
        return esc(part)
          .replace(
            /\[([^\]\n]{1,120})\]\((https?:\/\/[^\s)<>"]+|\/[^\s)<>"]*)\)/g,
            '<a class="ac-md-link" href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
          )
          .replace(
            /(^|[\s(（【\[「『“‘《〈,，。！？:：;；、])@([\u4e00-\u9fa5A-Za-z0-9_-]{1,20})/g,
            (full, lead, handle) => {
              const matchedRole = findMentionRole(handle);
              if (matchedRole) {
                return `${lead}<span class="ac-inline-label is-mention has-av"><span class="ac-mention-av">${renderRoleAvatar(matchedRole, 'xs')}</span><span>@${handle}</span></span>`;
              }
              return `${lead}<span class="ac-inline-label is-mention">@${handle}</span>`;
            }
          )
          .replace(
            /(^|[\s(（「『“‘])(\/[\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{0,24})(?=$|[\s)）」』”’，。！？,;:：])/g,
            '$1<span class="ac-inline-label is-skill">$2</span>'
          )
          .replace(
            /(^|[\s(（【\[,，。！？:：;；])#([\u4e00-\u9fa5A-Za-z0-9_-]{1,28})(?=$|[\s)）】\]，。！？,;:：])/g,
            (full, lead, tag) => {
              if (/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(tag)) return full;
              return `${lead}<span class="ac-hash-label is-inline"><span class="ac-hash-sym">#</span><span class="ac-hash-txt">${tag}</span></span>`;
            }
          )
          .replace(/\*\*([^\n*]+?)\*\*/g, '<strong>$1</strong>')
          .replace(/~~([^\n~]+?)~~/g, '<del>$1</del>')
          .replace(/(^|[\s(（【\[「『，。；：])\*([^\s*\n][^*\n]*?[^\s*\n]|[^\s*\n])\*(?=$|[\s)）】\]」』，。！？；：.,;:])/g, '$1<em>$2</em>');
      })
      .join('');
  };

  const splitTableRow = (line) => {
    const trimmed = String(line || '').trim().replace(/^\|/, '').replace(/\|$/, '');
    return trimmed.split('|').map((cell) => cell.trim());
  };

  const isTableSep = (line) => /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(String(line || ''));

  const blocks = text.split(/```([\s\S]*?)```/g);
  let out = '';

  for (let i = 0; i < blocks.length; i += 1) {
    if (i % 2 === 1) {
      const rawBlock = blocks[i].replace(/^\n/, '').replace(/\n$/, '');
      const firstNl = rawBlock.indexOf('\n');
      let lang = 'code';
      let body = rawBlock;
      if (firstNl >= 0) {
        const firstLine = rawBlock.slice(0, firstNl).trim();
        if (/^[a-zA-Z0-9_+#.-]{1,24}$/.test(firstLine)) {
          lang = firstLine;
          body = rawBlock.slice(firstNl + 1);
        }
      }
      out += `
        <div class="ac-code-block">
          <div class="ac-code-head">
            <span class="ac-code-lang"><span class="ac-code-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="mono">${esc(lang)}</span></span>
            <button type="button" class="ac-btn subtle sm ac-code-copy-btn" data-ac-copy="${esc(body)}">复制代码</button>
          </div>
          <pre class="ac-code">${esc(body)}</pre>
        </div>
      `;
      continue;
    }

    const lines = blocks[i].split('\n');
    let idx = 0;
    let paraLines = [];

    const flushPara = () => {
      if (!paraLines.length) return;
      const html = paraLines.map((l) => renderInline(l)).join('<br>');
      out += `<p>${html}</p>`;
      paraLines = [];
    };

    while (idx < lines.length) {
      const line = lines[idx];
      const trimmed = line.trim();

      // Blank line -> true paragraph break
      if (!trimmed) {
        flushPara();
        idx += 1;
        continue;
      }

      // Horizontal rule
      if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
        flushPara();
        out += '<hr class="ac-md-hr">';
        idx += 1;
        continue;
      }

      // Headings (# to ####)
      const hMatch = trimmed.match(/^(#{1,4})\s+(.+?)\s*#*$/);
      if (hMatch) {
        flushPara();
        const lvl = hMatch[1].length;
        const tag = lvl === 1 ? 'h2' : lvl === 2 ? 'h3' : lvl === 3 ? 'h4' : 'h5';
        out += `<${tag} class="ac-md-h ac-md-h${lvl}">${renderInline(hMatch[2])}</${tag}>`;
        idx += 1;
        continue;
      }

      // GFM Pipe Table
      if (trimmed.includes('|') && idx + 1 < lines.length && isTableSep(lines[idx + 1])) {
        flushPara();
        const headers = splitTableRow(trimmed);
        idx += 2;
        const bodyRows = [];
        while (idx < lines.length && lines[idx].trim().includes('|') && lines[idx].trim()) {
          bodyRows.push(splitTableRow(lines[idx]));
          idx += 1;
        }
        const thHtml = headers.map((h) => `<th>${renderInline(h)}</th>`).join('');
        const trHtml = bodyRows
          .map(
            (cols) =>
              `<tr>${headers
                .map((_, ci) => `<td>${renderInline(cols[ci] ?? '')}</td>`)
                .join('')}</tr>`
          )
          .join('');
        out += `<div class="ac-md-table-wrap"><table class="ac-md-table"><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`;
        continue;
      }

      // Blockquote / GitHub Callout (> [!TIP] / > ...)
      if (/^>\s?/.test(trimmed)) {
        flushPara();
        const qLines = [];
        while (idx < lines.length && /^\s*>\s?/.test(lines[idx])) {
          qLines.push(lines[idx].replace(/^\s*>\s?/, ''));
          idx += 1;
        }
        const calloutMatch = qLines[0]?.trim().match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i);
        if (calloutMatch) {
          const kindKey = calloutMatch[1].toLowerCase();
          const calloutMeta = {
            note: { cls: 'is-note', title: '说明' },
            tip: { cls: 'is-tip', title: '建议' },
            important: { cls: 'is-important', title: '重点' },
            warning: { cls: 'is-warn', title: '注意' },
            caution: { cls: 'is-danger', title: '警示' },
          }[kindKey] || { cls: 'is-note', title: '说明' };
          const bodyHtml = qLines
            .slice(1)
            .join('\n')
            .split(/\n\s*\n/)
            .filter((p) => p.trim())
            .map((p) => `<p>${p.split('\n').map((l) => renderInline(l)).join('<br>')}</p>`)
            .join('');
          out += `<div class="ac-md-callout ${calloutMeta.cls}"><div class="ac-md-callout-title">${calloutMeta.title}</div><div class="ac-md-callout-body">${bodyHtml}</div></div>`;
        } else {
          const qHtml = qLines
            .join('\n')
            .split(/\n\s*\n/)
            .filter((p) => p.trim())
            .map((p) => `<p>${p.split('\n').map((l) => renderInline(l)).join('<br>')}</p>`)
            .join('');
          out += `<blockquote class="ac-md-quote">${qHtml}</blockquote>`;
        }
        continue;
      }

      // Unordered list (- / * / •) + Task checkboxes
      if (/^\s*[-*•]\s+/.test(line)) {
        flushPara();
        const items = [];
        while (idx < lines.length && /^\s*[-*•]\s+/.test(lines[idx])) {
          const itemRaw = lines[idx].replace(/^\s*[-*•]\s+/, '');
          const taskMatch = itemRaw.match(/^\[(x|X| )\]\s+(.*)$/);
          if (taskMatch) {
            const done = taskMatch[1].toLowerCase() === 'x';
            items.push(
              `<li class="ac-md-task ${done ? 'is-done' : ''}"><span class="ac-md-check" aria-hidden="true">${done ? '✓' : ''}</span><span>${renderInline(taskMatch[2])}</span></li>`
            );
          } else {
            items.push(`<li>${renderInline(itemRaw)}</li>`);
          }
          idx += 1;
        }
        out += `<ul class="ac-md-ul">${items.join('')}</ul>`;
        continue;
      }

      // Ordered list (1. / 1) )
      if (/^\s*\d+[.)]\s+/.test(line)) {
        flushPara();
        const items = [];
        while (idx < lines.length && /^\s*\d+[.)]\s+/.test(lines[idx])) {
          const itemRaw = lines[idx].replace(/^\s*\d+[.)]\s+/, '');
          items.push(`<li>${renderInline(itemRaw)}</li>`);
          idx += 1;
        }
        out += `<ol class="ac-md-ol">${items.join('')}</ol>`;
        continue;
      }

      // Regular paragraph line
      paraLines.push(line);
      idx += 1;
    }

    flushPara();
  }

  return out || '<p></p>';
}

const ASSISTANT_SESSION_GROUP_ID = ASSISTANT_ROOM_ID;

const BUILTIN_SLASH_COMMANDS = Object.freeze([
  { id: 'cmd-subagent', command: '/subagent', title: '派发或复用子代理', description: '派发或复用子代理处理子任务（加 --new 强制新开）', argsHint: '[--new] <任务>', singleChatOnly: true },
  { id: 'cmd-btw', command: '/btw', title: '临时旁白快问', description: '右下角弹出独立小窗追问，只读继承上下文，不污染主会话', argsHint: '[问题]' },
  { id: 'cmd-clear', command: '/clear', title: '清空上下文并折叠', description: '插入上下文分割线，丢弃旧上下文并默认折叠上方对话', argsHint: '' },
  { id: 'cmd-new', command: '/new', title: '新建空白会话', description: '助手/私聊保留旧会话并新建空白对话；频道开启新话题段', argsHint: '[标题]' },
  { id: 'cmd-compact', command: '/compact', title: '压缩当前上下文', description: '提炼上下文摘要，释放 Token 预算', argsHint: '' },
  { id: 'cmd-stop', command: '/stop', title: '停止当前生成', description: '中止当前会话中正在运行的全部 AI 任务', argsHint: '' },
  { id: 'cmd-help', command: '/help', title: '快捷指令说明', description: '查看全部内置指令与常用操作技巧', argsHint: '' },
]);

function editDistance(a, b) {
  const s = String(a || '').toLowerCase();
  const t = String(b || '').toLowerCase();
  const m = s.length;
  const n = t.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[m][n];
}

function highlightSearchSnippet(snippet, query) {
  const raw = String(snippet || '');
  const q = String(query || '').trim();
  if (!raw) return '';
  if (!q) return esc(raw);
  const terms = q
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .slice(0, 6);
  if (!terms.length) return esc(raw);
  const pattern = new RegExp(
    `(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`,
    'gi'
  );
  let out = '';
  let lastIdx = 0;
  for (const m of raw.matchAll(pattern)) {
    const idx = m.index ?? 0;
    if (idx > lastIdx) out += esc(raw.slice(lastIdx, idx));
    out += `<mark class="ac-search-mark">${esc(m[0])}</mark>`;
    lastIdx = idx + m[0].length;
  }
  if (lastIdx < raw.length) out += esc(raw.slice(lastIdx));
  return out;
}

export function normalizeRoomContract(rawRoom) {
  if (!rawRoom || typeof rawRoom !== 'object') return null;
  const rawSg = String(rawRoom.sessionGroupId || '').trim();
  const isSubagent = rawRoom.kind === 'subagent';
  const isAsst =
    !isSubagent &&
    (rawRoom.id === ASSISTANT_ROOM_ID ||
      rawRoom.kind === 'assistant' ||
      rawSg === ASSISTANT_SESSION_GROUP_ID);
  const isDm =
    !isSubagent &&
    !isAsst &&
    (rawRoom.kind === 'dm' ||
      String(rawRoom.id || '').startsWith('room-dm-') ||
      rawSg.startsWith('room-dm-'));
  const dmRoleId = isDm
    ? String(
        rawRoom.dmRoleId ||
          rawRoom.targetRoleId ||
          rawRoom.defaultRoleId ||
          (rawSg.startsWith('room-dm-') ? rawSg.slice('room-dm-'.length) : '') ||
          (Array.isArray(rawRoom.members) && rawRoom.members.length === 1 ? rawRoom.members[0] : '') ||
          (Array.isArray(rawRoom.memberRoleIds) && rawRoom.memberRoleIds.length === 1
            ? rawRoom.memberRoleIds[0]
            : '') ||
          (String(rawRoom.id || '').startsWith('room-dm-')
            ? String(rawRoom.id).slice('room-dm-'.length).split('--')[0].split('-sess-')[0].split('-s-')[0]
            : '')
      ).trim()
    : String(rawRoom.dmRoleId || '').trim();
  const sessionGroupId =
    rawSg ||
    (isAsst ? ASSISTANT_SESSION_GROUP_ID : isDm && dmRoleId ? `room-dm-${dmRoleId}` : '');
  const members = Array.isArray(rawRoom.members)
    ? rawRoom.members
    : Array.isArray(rawRoom.memberRoleIds)
      ? rawRoom.memberRoleIds
      : isAsst
        ? ['chief']
        : isDm && dmRoleId
          ? [dmRoleId]
          : [];
  const subagentExtras = isSubagent
    ? {
        parentRoomId: String(rawRoom.parentRoomId || rawRoom.parent_room_id || '').trim(),
        spawnedByMsgId: String(rawRoom.spawnedByMsgId || rawRoom.spawned_by_msg_id || '').trim(),
        subagentSource:
          String(rawRoom.subagentSource || rawRoom.subagent_source || 'kuro_native').trim() || 'kuro_native',
        subagentRoleKey: String(rawRoom.subagentRoleKey || rawRoom.subagent_role_key || '').trim(),
        subagentState:
          String(rawRoom.subagentState || rawRoom.subagent_state || 'standby').trim() || 'standby',
        subagentSummary: String(rawRoom.subagentSummary || rawRoom.subagent_summary || '').trim(),
        reuseCount: Math.max(0, Number(rawRoom.reuseCount ?? rawRoom.reuse_count ?? 0)),
        modelOverride: String(rawRoom.modelOverride || rawRoom.model_override || '').trim(),
      }
    : {};
  return {
    ...rawRoom,
    kind: isSubagent ? 'subagent' : isAsst ? 'assistant' : isDm ? 'dm' : 'channel',
    origin: rawRoom.origin || (isSubagent ? 'subagent' : isAsst ? 'system' : isDm ? 'dm' : 'manual'),
    sessionGroupId,
    ...(dmRoleId ? { dmRoleId } : {}),
    ...subagentExtras,
    archived: Boolean(rawRoom.archived),
    pinned: Boolean(rawRoom.pinned),
    messageCount: Math.max(0, Number(rawRoom.messageCount ?? 0)),
    lastMessagePreview: String(rawRoom.lastMessagePreview || ''),
    unreadCount: Math.max(0, Number(rawRoom.unreadCount || 0)),
    members,
  };
}

export function normalizeRoomsList(rawRooms = []) {
  const list = (Array.isArray(rawRooms) ? rawRooms : [])
    .map(normalizeRoomContract)
    .filter((r) => Boolean(r && !isSubagentRoom(r)));
  if (!list.some((r) => isAssistantRoom(r))) {
    list.unshift({
      id: ASSISTANT_ROOM_ID,
      name: '主助理 · 小黑',
      description: '1v1 个人常驻助理 · 与 Panel 右侧悬浮栏互通，复杂任务自动拉起 #频道 多角色协同',
      topic: '1v1 个人常驻助理 · 与 Panel 右侧悬浮栏互通，复杂任务自动拉起 #频道 多角色协同',
      kind: 'assistant',
      origin: 'system',
      sessionGroupId: ASSISTANT_SESSION_GROUP_ID,
      archived: false,
      pinned: true,
      members: ['chief'],
      memberRoleIds: ['chief'],
      runningCount: 0,
      pendingApprovalCount: 0,
      unreadCount: 0,
      messageCount: 0,
      lastMessagePreview: '',
    });
  }
  return list;
}

export async function patchChannelRoom(roomId, patch) {
  if (!roomId || !patch || typeof patch !== 'object') return null;
  const path = `/api/agent-chat/rooms/${encodeURIComponent(roomId)}`;
  try {
    const res = await apiPatch(path, patch);
    return res?.room ? normalizeRoomContract(res.room) : null;
  } catch (err) {
    if (err?.status === 404 || err?.status === 405) {
      const fallbackRes = await apiPut(path, patch);
      return fallbackRes?.room ? normalizeRoomContract(fallbackRes.room) : null;
    }
    throw err;
  }
}

const PANEL_TONES = new Set(['blue', 'indigo', 'teal', 'ok', 'warn', 'danger']);

function normalizePanelTone(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'green' || s === 'success') return 'ok';
  if (s === 'amber' || s === 'warning' || s === 'yellow') return 'warn';
  if (s === 'red' || s === 'error' || s === 'critical') return 'danger';
  if (s === 'purple' || s === 'violet') return 'indigo';
  if (s === 'cyan') return 'teal';
  return PANEL_TONES.has(s) ? s : 'blue';
}

export function extractLegacyPanelSnapshot(rawContent) {
  const text = String(rawContent || '');
  const markerRe = /(?:^|\n)📊\s*(?:\*\*)?实时面板数据快照(?:\*\*)?[:：]?\s*\n/;
  const match = text.match(markerRe);
  if (!match || typeof match.index !== 'number') {
    return { cleanedContent: text, fallbackCards: [] };
  }

  const before = text.slice(0, match.index).trimEnd();
  const afterStart = match.index + match[0].length;
  const rest = text.slice(afterStart);
  const restLines = rest.split('\n');
  const snapLines = [];
  let consumeCount = 0;

  for (let i = 0; i < restLines.length; i += 1) {
    const line = restLines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      if (snapLines.length > 0) {
        consumeCount = i + 1;
        break;
      }
      consumeCount = i + 1;
      continue;
    }
    if (/^[-•*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      snapLines.push(trimmed.replace(/^(?:[-•*]|\d+\.)\s+/, ''));
      consumeCount = i + 1;
    } else if (snapLines.length === 0 && trimmed.length <= 120 && /[:：]/.test(trimmed)) {
      snapLines.push(trimmed);
      consumeCount = i + 1;
    } else {
      break;
    }
  }

  if (snapLines.length === 0) {
    return { cleanedContent: text, fallbackCards: [] };
  }

  const trailing = restLines.slice(consumeCount).join('\n').trimStart();
  const cleanedContent = [before, trailing].filter(Boolean).join('\n\n').trim();

  const kpis = [];
  const items = [];
  const inferTone = (lbl, val) => {
    const lower = `${lbl} ${val}`.toLowerCase();
    const isZeroAlert = /^0(?:\s*(?:项|条|个|次|台))?$/.test(val);
    if (isZeroAlert) return 'ok';
    if (/异常|告警|失败|离线|错误|拦截|危|danger|error/.test(lower)) return 'warn';
    if (/正常|在线|健康|通过|running|ok/.test(lower)) return 'ok';
    return 'blue';
  };
  const metricClauseRe =
    /^([\u4e00-\u9fa5A-Za-z0-9/_\-\s]{2,14}?)\s*[:：]?\s*(\d+(?:\.\d+)?(?:\s*(?:个|项|条|台|次|%|MB|GB|TB|ms|s|小时|天|份|枚))?(?:\s*\/\s*\d+(?:\.\d+)?)?)$/;

  for (const rawLine of snapLines) {
    const cleanLine = rawLine.replace(/\*\*/g, '').replace(/`/g, '').trim();
    const pair = cleanLine.match(/^([^:：]{1,22})[:：]\s*(.+)$/);
    if (pair && kpis.length < 6 && pair[2].length <= 16 && !/[，,；;]/.test(pair[2])) {
      const lbl = pair[1].trim();
      const val = pair[2].trim();
      kpis.push({ label: lbl, value: val, sub: '', tone: inferTone(lbl, val) });
    } else if (pair && /[，,；;]/.test(pair[2])) {
      const prefix = pair[1].trim();
      const clauses = pair[2]
        .split(/[，,；;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const leftover = [];
      for (const cl of clauses) {
        const m = cl.match(metricClauseRe);
        if (m && kpis.length < 6) {
          const lbl = m[1].trim();
          const val = m[2].trim();
          kpis.push({ label: lbl, value: val, sub: '', tone: inferTone(lbl, val) });
        } else {
          leftover.push(cl);
        }
      }
      if (leftover.length && items.length < 6) {
        items.push({ name: prefix, meta: leftover.join(' · '), status: '', tone: 'blue' });
      }
    } else if (items.length < 6) {
      if (pair) {
        items.push({ name: pair[1].trim(), meta: pair[2].trim(), status: '', tone: 'blue' });
      } else {
        items.push({ name: cleanLine, meta: '', status: '', tone: 'blue' });
      }
    }
  }

  if (!kpis.length && !items.length) {
    return { cleanedContent: text, fallbackCards: [] };
  }

  return {
    cleanedContent,
    fallbackCards: [
      {
        view: 'home',
        title: '实时面板数据快照',
        badge: '面板快照',
        tone: 'blue',
        kpis,
        items,
        foot: '',
        actionLabel: '查看首页 ↗',
        actionView: 'home',
      },
    ],
  };
}

export function renderPanelCardsHtml(panelCards, { compact = false } = {}) {
  if (!Array.isArray(panelCards) || panelCards.length === 0) return '';
  const cardsHtml = panelCards
    .filter((c) => c && typeof c === 'object')
    .map((card) => {
      const tone = normalizePanelTone(card.tone);
      const kpis = Array.isArray(card.kpis) ? card.kpis.slice(0, 6) : [];
      const items = Array.isArray(card.items) ? card.items.slice(0, 5) : [];
      const actionView = String(card.actionView || card.view || '').trim();
      const actionLabel = String(card.actionLabel || '查看面板 ↗').trim();

      const kpisHtml = kpis.length
        ? `
          <div class="ac-panel-kpis">
            ${kpis
              .map((kpi) => {
                const kt = normalizePanelTone(kpi?.tone || tone);
                return `
                  <div class="ac-panel-kpi tone-${esc(kt)}">
                    <span class="ac-panel-kpi-label">${esc(kpi?.label || '')}</span>
                    <span class="ac-panel-kpi-val mono">${esc(String(kpi?.value ?? '—'))}</span>
                    ${kpi?.sub ? `<span class="ac-panel-kpi-sub">${esc(kpi.sub)}</span>` : ''}
                  </div>
                `;
              })
              .join('')}
          </div>
        `
        : '';

      const itemsHtml = items.length
        ? `
          <div class="ac-panel-items">
            ${items
              .map((it) => {
                const itTone = normalizePanelTone(it?.tone || 'blue');
                return `
                  <div class="ac-panel-item">
                    <div class="ac-panel-item-main">
                      <span class="ac-panel-item-name">${esc(it?.name || '')}</span>
                      ${it?.meta ? `<span class="ac-panel-item-meta">${esc(it.meta)}</span>` : ''}
                    </div>
                    ${it?.status ? `<span class="ac-pill ${esc(itTone)} ac-panel-item-st">${esc(it.status)}</span>` : ''}
                  </div>
                `;
              })
              .join('')}
          </div>
        `
        : '';

      return `
        <div class="ac-panel-card tone-${esc(tone)}" data-panel-view="${esc(card.view || '')}">
          <div class="ac-panel-head">
            <div class="ac-panel-head-left">
              <span class="ac-panel-dot tone-${esc(tone)}" aria-hidden="true"></span>
              <strong class="ac-panel-title">${esc(card.title || '实时面板摘要')}</strong>
              ${card.badge ? `<span class="ac-pill ${esc(tone)}">${esc(card.badge)}</span>` : ''}
            </div>
            ${
              actionView
                ? `<button type="button" class="ac-panel-jump" data-panel-nav-view="${esc(actionView)}">${esc(actionLabel)}</button>`
                : ''
            }
          </div>
          ${kpisHtml}
          ${itemsHtml}
          ${card.foot ? `<div class="ac-panel-foot">${esc(card.foot)}</div>` : ''}
        </div>
      `;
    })
    .join('');

  if (!cardsHtml) return '';
  return `<div class="ac-panel-cards ${compact ? 'is-compact' : ''}">${cardsHtml}</div>`;
}

export function renderSpawnedChannelCardHtml(
  spawnedChannel,
  roles = [],
  { editingKey = '', draftName = '', cardKey = '' } = {}
) {
  if (!spawnedChannel || typeof spawnedChannel !== 'object') return '';
  const sc = spawnedChannel;
  const roomId = String(sc.roomId || '');
  const name = String(sc.name || '协同频道');
  const exists = sc.exists !== false;
  const runningCount = Number(sc.runningCount || 0);
  const pendingApprovalCount = Number(sc.pendingApprovalCount || 0);
  const messageCount = Number(sc.messageCount || 0);
  const effectiveCardKey = cardKey || `spawn-${roomId}`;
  const isEditing = Boolean(editingKey && editingKey === effectiveCardKey && exists);

  const rMap = new Map((Array.isArray(roles) ? roles : []).map((r) => [r.id, r]));
  let memberRoles = [];
  if (Array.isArray(sc.memberRoles) && sc.memberRoles.length > 0) {
    memberRoles = sc.memberRoles.map((mr) => {
      if (typeof mr === 'string') return rMap.get(mr) || { id: mr, name: mr };
      return { ...(rMap.get(mr?.id) || {}), ...mr };
    });
  } else if (Array.isArray(sc.memberRoleIds) && sc.memberRoleIds.length > 0) {
    memberRoles = sc.memberRoleIds.map((rid) => rMap.get(rid) || { id: rid, name: rid });
  }

  let statusHtml = '';
  if (!exists) {
    statusHtml = `<span class="ac-pill">频道已移除</span>`;
  } else if (runningCount > 0) {
    statusHtml = `<span class="ac-pill blue"><span class="ac-pulse"></span>● ${esc(String(runningCount))} 角色协同中…</span>`;
  } else if (pendingApprovalCount > 0) {
    statusHtml = `<span class="ac-pill warn">🛡️ ${esc(String(pendingApprovalCount))} 项待审批</span>`;
  } else {
    statusHtml = `<span class="ac-pill ok">✓ ${esc(String(messageCount))} 条协作进展</span>`;
  }

  const avatarsHtml = memberRoles.length
    ? `
      <div class="ac-spawn-avatars" aria-label="协同角色">
        ${memberRoles
          .slice(0, 6)
          .map(
            (mr) =>
              `<span class="ac-spawn-av-item" title="${esc(mr.name || mr.id || '角色')}">${renderRoleAvatar(mr, 'xs')}</span>`
          )
          .join('')}
        ${memberRoles.length > 6 ? `<span class="ac-spawn-av-more mono">+${memberRoles.length - 6}</span>` : ''}
      </div>
    `
    : '';

  const previewText = String(sc.lastMessagePreview || sc.reason || '').trim();

  return `
    <div class="ac-spawn-channel-card" data-spawn-channel-card="${esc(roomId)}" data-spawn-card-key="${esc(effectiveCardKey)}">
      <div class="ac-spawn-top">
        <span class="ac-spawn-tag">✦ 已自动新建协同频道</span>
        ${statusHtml}
      </div>
      <div class="ac-spawn-mid">
        <div class="ac-spawn-title-wrap">
          ${
            isEditing
              ? `
              <div class="ac-spawn-rename-box">
                <span class="ac-spawn-hash">#</span>
                <input
                  type="text"
                  class="ac-input ac-spawn-rename-input"
                  data-spawn-rename-input="${esc(roomId)}"
                  data-spawn-card-key="${esc(effectiveCardKey)}"
                  maxlength="40"
                  value="${esc(draftName || name)}"
                  aria-label="编辑协同频道名称"
                />
              </div>
            `
              : `
              <strong
                class="ac-spawn-name ac-hash-label is-title"
                data-spawn-title-dbl="${esc(roomId)}"
                data-spawn-card-key="${esc(effectiveCardKey)}"
                data-spawn-cur-name="${esc(name)}"
                title="双击或点击改名直接修改频道名称"
              ><span class="ac-hash-sym">#</span><span class="ac-hash-txt">${esc(name)}</span></strong>
              ${
                exists
                  ? `<button
                      type="button"
                      class="ac-btn subtle sm ac-spawn-edit-btn"
                      data-spawn-rename-btn="${esc(roomId)}"
                      data-spawn-card-key="${esc(effectiveCardKey)}"
                      data-spawn-cur-name="${esc(name)}"
                      title="原地修改协同频道名称"
                    >✎ 改名</button>`
                  : ''
              }
            `
          }
        </div>
        ${avatarsHtml}
      </div>
      ${
        previewText
          ? `<div class="ac-spawn-preview" title="${esc(previewText)}">${esc(previewText)}</div>`
          : ''
      }
      <div class="ac-spawn-foot">
        ${
          exists
            ? `<button type="button" class="ac-btn primary sm ac-spawn-enter-btn" data-enter-spawn-channel="${esc(roomId)}">进入 #${esc(name)} 查看 ↗</button>`
            : `<button type="button" class="ac-btn subtle sm ac-spawn-enter-btn" disabled>频道已不可用</button>`
        }
      </div>
    </div>
  `;
}

export async function renderAgentHubView(hostEl, ctx, options = {}) {
  let destroyed = false;
  let pollTimer = null;
  let sseConnected = Boolean(window.__kuroAgentChatSseConnected);
  let sseRefetchTimer = null;
  let sseDeltaRafId = null;
  let fetchingRoomMsgs = false;
  let refetchRoomMsgsQueued = null;
  let roomMsgsInflightPromise = null;

  // Codex-style smooth 60fps streaming reveal + live thinking clock + sticky scroll state
  const sessionRunningMsgIds = new Set();
  const completedRevealIds = new Set();
  const revealStates = new Map();
  let revealRafId = null;
  let thinkingClockTimer = null;
  let userDetachedScroll = false;

  const pageMode = ['chat', 'schedules', 'usage', 'settings'].includes(options?.mode)
    ? options.mode
    : 'chat';
  let activeTab =
    pageMode === 'schedules'
      ? 'schedules'
      : pageMode === 'usage'
        ? 'usage'
        : pageMode === 'settings'
          ? 'settings'
          : 'chat';
  let settingsTab = 'roles'; // 'roles' | 'skills' | 'engine' | 'mcp'
  let roleSearchQuery = '';
  let engineAdvOpen = false;
  let engineConnEditOpen = false;
  let focusedRoleId = '';
  let returnRoomId = '';
  let roleDetailDraft = null;
  let roleDetailAvatarGroup = '全部';
  let roleDetailSaving = false;
  let skillsList = [];
  let skillsLoaded = false;
  let skillsSearchQuery = '';
  let skillsCategoryFilter = 'all';
  let selectedSkillId = '';
  let skillConfirmDeleteId = '';
  let skillSaving = false;
  let openRoleAvatarPickerId = '';
  let inlineAvatarGroup = '全部';
  let savingRoleAvatarId = '';
  let pendingRoomId = '';
  let pendingJumpMsgId = '';
  let pendingDraftAt = '';
  let pendingFocusComposer = false;
  let pendingOpenCreateRole = false;
  let pendingOpenCreateChannel = false;

  let rightTab = 'tasks'; // tasks | artifacts | members | context | brain
  let brainAttentionCount = 0;
  let brainPaneHandle = null;
  let brainPaneRoleId = '';
  let proactiveSettingsHandle = null;
  let roleMemoryPanelHandle = null;
  let pendingDraftText = '';
  let inspectRoleId = '';
  let highlightedCtxRoleId = '';
  let inspectorCollapsed = false;
  let roomSwapAnimPending = false;
  let rightPaneAnimPending = false;
  let roomMemberMutating = false;
  let ctxPopoverOpen = false;
  let taskCtxDetailOpen = false;
  let revealedSecretIds = new Set();
  let composerText = '';
  let composerHtml = '';
  let composerAttachments = []; // Array<{ id, title, mimeType, category, previewUrl, sizeBytes }>
  let teamEgmMode = false;
  let replyToMessages = []; // Array<{ id, sender, excerpt, time, roleId }>
  let sending = false;
  let lastRenderedRoomId = '';
  let lastRenderedStreamSig = '';
  let activeModelPickerPop = null; // { el, anchor, onOutside, onKey, onScroll }
  let compactingKey = ''; // '' | 'all' | roleId
  let startingDmRoleId = '';
  let mentionOpen = false;
  let mentionIdx = 0;
  let mentionCandidates = [];
  let customSkills = loadCustomSkills();
  let skillMenuOpen = false;
  let skillMenuIdx = 0;
  let skillCandidates = [...customSkills];
  let openTraceIds = new Set();
  const expandedLongMsgIds = new Set();
  const expandedSegmentIds = new Set();
  const visibleSegmentCountByRoom = new Map();
  let lastSegmentRevealAt = 0;

  function getRoomVisibleSegmentCount(roomId) {
    return Math.max(1, Number(visibleSegmentCountByRoom.get(roomId) || 1));
  }

  function countRoomDividerSegments() {
    let n = 0;
    for (const m of messages || []) {
      if (m && m.senderType === 'divider') n += 1;
    }
    return n;
  }

  function ensureSegmentDividerVisible(dividerId) {
    if (!dividerId || !activeRoomId) return false;
    const divIds = [];
    for (const m of messages || []) {
      if (m && m.senderType === 'divider') divIds.push(m.id);
    }
    const idx = divIds.indexOf(dividerId);
    if (idx < 0) return false;
    const needed = divIds.length - idx;
    const cur = getRoomVisibleSegmentCount(activeRoomId);
    if (needed > cur) {
      visibleSegmentCountByRoom.set(activeRoomId, needed);
      return true;
    }
    return false;
  }

  function revealNextOlderSegmentInPlace() {
    if (!activeRoomId) return false;
    const total = countRoomDividerSegments();
    const cur = getRoomVisibleSegmentCount(activeRoomId);
    if (cur >= total) return false;
    const now = Date.now();
    if (now - lastSegmentRevealAt < 420) return false;
    lastSegmentRevealAt = now;
    const streamEl = hostEl.querySelector('#acStream');
    const prevHeight = streamEl ? streamEl.scrollHeight : 0;
    const prevTop = streamEl ? streamEl.scrollTop : 0;
    visibleSegmentCountByRoom.set(activeRoomId, Math.min(total, cur + 1));
    updateChatStageInPlace({ forceStream: true, scrollBottom: false, stickIfNearBottom: false });
    const nextStreamEl = hostEl.querySelector('#acStream');
    if (nextStreamEl && prevHeight > 0) {
      const added = Math.max(0, nextStreamEl.scrollHeight - prevHeight);
      if (added > 0) {
        nextStreamEl.scrollTop = prevTop + added;
      }
    }
    return true;
  }
  const DEFAULT_VISIBLE_HISTORY = 20;
  const EXPAND_HISTORY_STEP = 30;
  const visibleHistoryLimitByRoom = new Map();
  let isImeComposing = false;

  // Multi-session switcher & Archive popover state (assistant & dm)
  let sessionPopOpen = false;
  let sessionRailCollapsed = (() => {
    try {
      return localStorage.getItem('kuro_session_rail_collapsed') === '1';
    } catch {
      return false;
    }
  })();
  let sessionArchivedFoldOpen = false;
  const completedAlertSessionIds = new Set();
  const notifiedCompletedMsgIds = new Set();
  const runningAlertSessionIds = new Set();
  const origDocTitle = typeof document !== 'undefined' ? document.title : '';

  // Single-Chat Subagent Tree, Navigation & Reuse State (T3-style)
  const subagentsByParent = new Map(); // parentRoomId -> SubagentRoom[]
  const expandedSubagentParents = new Set(); // parentRoomId explicitly expanded
  const collapsedSubagentParents = new Set(); // parentRoomId explicitly collapsed by user
  const unreadDoneSubagentIds = new Set(); // subagentId completed in background (green dot)
  const notifiedSubagentDoneKeys = new Set(); // dedupe completion toast
  const parentScrollMemory = new Map(); // parentRoomId -> scrollTop
  const syncedSubagentKeys = new Set(); // `${subagentId}:${lastMsgId}`
  let activeSubagentParentId = '';
  let subagentActionBusyId = '';

  function isSingleChatParentRoom(roomObj) {
    return Boolean(roomObj && !isSubagentRoom(roomObj) && (isAssistantRoom(roomObj) || isDmRoom(roomObj)));
  }

  function isBuiltinCommandAllowedInRoom(cmd, roomObj = activeRoom()) {
    if (!cmd) return false;
    if (cmd.singleChatOnly) return isSingleChatParentRoom(roomObj);
    return true;
  }

  function sortSubagentRooms(list = []) {
    return [...(Array.isArray(list) ? list : [])].sort((a, b) => {
      const ta = Date.parse(a?.createdAt || a?.updatedAt || '') || 0;
      const tb = Date.parse(b?.createdAt || b?.updatedAt || '') || 0;
      return tb - ta;
    });
  }

  function getSubagentsForParent(parentId) {
    if (!parentId) return [];
    const list = subagentsByParent.get(parentId);
    return Array.isArray(list) ? list : [];
  }

  function getSubagentById(subagentId) {
    if (!subagentId) return null;
    for (const list of subagentsByParent.values()) {
      if (!Array.isArray(list)) continue;
      const found = list.find((s) => s && s.id === subagentId);
      if (found) return found;
    }
    return null;
  }

  function setSubagentsForParent(parentId, rawList) {
    const cleanPid = String(parentId || '').trim();
    if (!cleanPid || !Array.isArray(rawList)) return [];
    const normList = sortSubagentRooms(
      rawList
        .map((item) =>
          normalizeRoomContract({
            ...(item || {}),
            kind: 'subagent',
            parentRoomId: item?.parentRoomId || item?.parent_room_id || cleanPid,
          })
        )
        .filter((s) => s && s.id && !s.archived)
    );
    subagentsByParent.set(cleanPid, normList);
    return normList;
  }

  function hydrateSubagentsByParent(rawMap) {
    if (!rawMap || typeof rawMap !== 'object') return;
    for (const [pid, arr] of Object.entries(rawMap)) {
      if (pid && Array.isArray(arr)) {
        setSubagentsForParent(pid, arr);
      }
    }
  }

  function upsertSubagentRoom(rawSub) {
    if (!rawSub || typeof rawSub !== 'object') return null;
    const norm = normalizeRoomContract({ ...rawSub, kind: 'subagent' });
    if (!norm || !norm.id) return null;
    const pid = norm.parentRoomId || activeSubagentParentId || '';
    if (!pid) return norm;
    norm.parentRoomId = pid;
    const prevList = getSubagentsForParent(pid);
    const idx = prevList.findIndex((s) => s.id === norm.id);
    const merged = idx >= 0 ? { ...prevList[idx], ...norm } : norm;
    const nextList = idx >= 0 ? prevList.map((s, i) => (i === idx ? merged : s)) : [merged, ...prevList];
    subagentsByParent.set(pid, sortSubagentRooms(nextList));
    return merged;
  }

  function removeSubagentRoom(subagentId, parentIdHint = '') {
    if (!subagentId) return;
    unreadDoneSubagentIds.delete(subagentId);
    const targetPids = parentIdHint ? [parentIdHint] : Array.from(subagentsByParent.keys());
    for (const pid of targetPids) {
      const list = subagentsByParent.get(pid);
      if (!Array.isArray(list)) continue;
      const next = list.filter((s) => s.id !== subagentId);
      if (next.length !== list.length) {
        subagentsByParent.set(pid, next);
      }
    }
  }

  function isParentSubagentsExpanded(parentId, subList = getSubagentsForParent(parentId)) {
    if (!parentId || !Array.isArray(subList) || subList.length === 0) return false;
    if (collapsedSubagentParents.has(parentId)) return false;
    if (expandedSubagentParents.has(parentId)) return true;
    const curRoom = activeRoom();
    const curParentId = isSubagentRoom(curRoom) ? curRoom.parentRoomId || activeSubagentParentId : activeRoomId;
    return parentId === curParentId || subList.some((s) => s.subagentState === 'running');
  }

  function getEffectiveParentRoom(roomObj = activeRoom()) {
    if (!roomObj) return null;
    if (!isSubagentRoom(roomObj)) return roomObj;
    const pid = roomObj.parentRoomId || activeSubagentParentId || '';
    if (!pid) return null;
    return (
      rooms.find((r) => r.id === pid) ||
      sessionPopData.sessions.find((s) => s.id === pid) ||
      null
    );
  }

  function getSubagentStateMeta(state, source = 'kuro_native', isUnreadDone = false) {
    const st = String(state || '').trim().toLowerCase();
    const isAcp = source === 'acp_observed';
    if (st === 'running') {
      return { state: 'running', cls: 'is-running', dotCls: 'is-running', label: '运行中', railTag: '运行中' };
    }
    if (st === 'failed') {
      return { state: 'failed', cls: 'is-failed', dotCls: 'is-failed', label: '失败', railTag: '失败' };
    }
    if (st === 'cancelled') {
      return { state: 'cancelled', cls: 'is-cancelled', dotCls: 'is-idle', label: '已停止', railTag: '已停' };
    }
    if (st === 'readonly' || isAcp) {
      return { state: 'readonly', cls: 'is-readonly', dotCls: 'is-acp', label: '只读', railTag: 'ACP' };
    }
    return {
      state: 'standby',
      cls: 'is-standby',
      dotCls: isUnreadDone ? 'is-done' : 'is-standby',
      label: '待命',
      railTag: isUnreadDone ? '已完成' : '待命',
    };
  }

  function stripMarkdownForPreview(raw) {
    return String(raw || '')
      .replace(/```[\s\S]*?```/g, ' [代码] ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图片]')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/(\*\*|__|\*|_|~~)/g, '')
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function fmtShortRelTime(isoOrMs) {
    if (!isoOrMs) return '';
    const ts = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
    if (!Number.isFinite(ts)) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return '刚刚';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
    const days = Math.floor(diffSec / 86400);
    if (days === 1) return '昨天';
    if (days < 30) return `${days}天`;
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }

  function playSoftCompletionChime(isError = false) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ac = new AudioCtx();
      if (ac.state === 'suspended') {
        ac.resume().catch(() => {});
      }
      const now = ac.currentTime;
      const notes = isError ? [440, 349.23] : [659.25, 880];
      notes.forEach((freq, idx) => {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.11);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.055, now + idx * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.24);
        osc.connect(gain);
        gain.connect(ac.destination);
        osc.start(now + idx * 0.11);
        osc.stop(now + idx * 0.11 + 0.26);
      });
      setTimeout(() => ac.close().catch(() => {}), 800);
    } catch {
      // ignore autoplay / audio errors
    }
  }

  function showSessionCompletionBanner(targetRoom, status = 'completed') {
    if (destroyed || !targetRoom?.id) return;
    const isErr = status === 'failed';
    const isSub = isSubagentRoom(targetRoom);
    const title = isSub ? String(targetRoom.name || '子代理').trim() : getSessionDisplayTitle(targetRoom);
    const parentRm = isSub ? getEffectiveParentRoom(targetRoom) : null;
    const roleObj = roles.find((r) => r.id === targetRoom.defaultRoleId);
    const label = isSub
      ? `⑂ ${title}${parentRm ? ` · ${getSessionDisplayTitle(parentRm)}` : ''}`
      : targetRoom.kind === 'assistant'
        ? `小黑 · ${title}`
        : roleObj?.name && !title.includes(roleObj.name)
          ? `${roleObj.name} · ${title}`
          : title;
    const subText = isSub
      ? isErr
        ? '子代理执行失败，点击查看详情'
        : '子代理执行完成，进入待命可继续追问'
      : isErr
        ? '执行中断或出错，点击查看详情'
        : '本轮回复已完成';

    let stack = document.getElementById('acDoneToastStack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'acDoneToastStack';
      stack.className = 'ac-done-toast-stack';
      document.body.appendChild(stack);
    }

    const card = document.createElement('div');
    card.className = `ac-done-toast ${isErr ? 'is-err' : 'is-ok'}`;
    card.innerHTML = `
      <span class="ac-done-toast-dot" aria-hidden="true">${isErr ? '!' : AC_ICONS.check}</span>
      <div class="ac-done-toast-body">
        <div class="ac-done-toast-title">${esc(label)}</div>
        <div class="ac-done-toast-sub">${esc(subText)}</div>
      </div>
      <button type="button" class="ac-done-toast-go">查看</button>
      <button type="button" class="ac-done-toast-x" aria-label="关闭提醒">✕</button>
    `;
    const dismiss = () => {
      card.classList.add('is-leaving');
      setTimeout(() => card.remove(), 180);
    };
    const timer = setTimeout(dismiss, 7000);
    card.querySelector('.ac-done-toast-x')?.addEventListener('click', () => {
      clearTimeout(timer);
      dismiss();
    });
    card.querySelector('.ac-done-toast-go')?.addEventListener('click', () => {
      clearTimeout(timer);
      dismiss();
      if (isSub) {
        enterSubagentView(targetRoom.id, { focusComposer: false, roomObj: targetRoom });
      } else {
        selectChannelInPlace(targetRoom.id, { focusComposer: true, roomObj: targetRoom });
      }
    });
    stack.appendChild(card);
    while (stack.children.length > 3) {
      stack.firstElementChild?.remove();
    }
  }

  function showSessionDoneToast(targetRoom, status = 'completed') {
    showSessionCompletionBanner(targetRoom, status);
  }

  function handleSessionCompletionSignal({ roomId, messageId, status = 'completed' }) {
    if (!roomId || destroyed) return;
    if (messageId) {
      if (notifiedCompletedMsgIds.has(messageId)) return;
      notifiedCompletedMsgIds.add(messageId);
      if (notifiedCompletedMsgIds.size > 120) {
        const first = notifiedCompletedMsgIds.values().next().value;
        if (first) notifiedCompletedMsgIds.delete(first);
      }
    }
    runningAlertSessionIds.delete(roomId);

    const targetRoom =
      rooms.find((r) => r.id === roomId) ||
      sessionPopData.sessions.find((s) => s.id === roomId) ||
      null;
    const isOtherRoom = roomId !== activeRoomId;
    const isTabHidden = typeof document !== 'undefined' && document.hidden;

    if (isOtherRoom) {
      completedAlertSessionIds.add(roomId);
      syncSessionPopoverInPlace();
      if (targetRoom) {
        showSessionCompletionBanner(targetRoom, status);
      }
      playSoftCompletionChime(status === 'failed');
    } else if (isTabHidden) {
      playSoftCompletionChime(status === 'failed');
      if (typeof document !== 'undefined') {
        document.title = `${status === 'failed' ? '⚠️ 执行异常' : '✓ 回复已完成'} · ${origDocTitle || 'Kuro Hub'}`;
      }
    }

    if (isTabHidden && typeof Notification !== 'undefined' && Notification.permission === 'granted' && targetRoom) {
      try {
        const n = new Notification(
          status === 'failed' ? 'Kuro Hub · 会话执行异常' : 'Kuro Hub · 会话回复已完成',
          { body: getSessionDisplayTitle(targetRoom), silent: true }
        );
        n.onclick = () => {
          window.focus();
          if (roomId !== activeRoomId) {
            selectChannelInPlace(roomId, { focusComposer: true, roomObj: targetRoom });
          }
          n.close();
        };
      } catch {
        // ignore
      }
    }
  }
  let sessionPopTab = 'active'; // 'active' | 'archived'
  let sessionPopFilter = '';
  let sessionPopLoading = false;
  let sessionPopData = { groupId: '', active: [], archived: [], sessions: [] };
  let sessionActionBusy = false;
  const lastActiveSessionByGroup = new Map();

  // /btw floating side-chat widget state (strictly in-memory, wiped on close or room switch)
  let btwOpen = false;
  let btwMessages = [];
  let btwBusy = false;
  let btwDraft = '';

  // Inline rename states (channel header + spawned channel cards)
  let editingHeaderRoomId = '';
  let editingHeaderDraftName = '';
  let editingSpawnCardKey = '';
  let editingSpawnDraftName = '';
  let renamingBusy = false;

  // Usage & Quota tab state
  let usageTab = 'quota'; // 'quota' | 'models'
  let gwKeyEditOpen = false;
  let hideDisabledModels = false;
  let togglingModelBusy = false;
  let activeRoleAssignPop = null; // { el, anchor, onOutside, onKey, onScroll }
  let usageDays = 7; // 7 | 30 | 90
  let usageFamilyFilter = 'all'; // all | gemini | codex | deepseek
  let usageTrendMode = 'combo'; // combo | area
  let usageLoading = false;
  let usageError = '';
  let usageData = null;
  let gatewayProbe = null;
  let gatewayProbing = false;
  let geminiRefreshing = false;

  // Gateway bidirectional model management state
  let gwSyncing = false;
  let gwFormMode = ''; // '' | 'add' | 'edit'
  let gwFormEditingId = '';
  let gwFormAdvancedOpen = false;
  let gwFormAdvancedTouched = false;
  let gwFormBusy = false;
  let gwConfirmDeleteId = '';
  let gwFormDraft = {
    modelName: '',
    providerModel: '',
    apiBase: '',
    apiKey: '',
    customLlmProvider: '',
    rpm: '',
    tpm: '',
    timeout: '',
    baseModel: '',
  };

  // Tab 2: ⏰ 定时任务 state
  let schedulesLoading = false;
  let schedulesError = '';
  let schedulesData = null; // { items, dshSynced, dshError, summary }
  let schedEngineFilter = 'all'; // all | local | dsh
  let schedFormMode = ''; // '' | 'add' | 'edit'
  let schedFormEditingId = '';
  let schedOriginalEngine = '';
  let schedFormBusy = false;
  let schedRunningKey = '';
  let schedConfirmDeleteKey = '';
  let schedExpandedRunsKey = ''; // `${engine}:${id}`
  let schedRunsByKey = new Map(); // key -> { loading, items, error }
  let schedOpenRunDetailKey = ''; // `${engine}:${reportId}`
  let schedRunDetailByKey = new Map(); // key -> { loading, detail, error }

  // Server state (declared before draft helpers to prevent TDZ)
  let loading = true;
  let loadError = '';
  let config = null;
  let routingStatus = null; // { preset, presets, pools, tierPreview }
  let routingPresetBusy = false;
  let connection = null;

  const DEFAULT_ROUTING_PRESETS = Object.freeze([
    { id: 'balanced', label: '均衡省额', shortDesc: '主力 Codex + Claude，保护低额 Gemini，DeepSeek 兜底' },
    { id: 'speed', label: '极速优先', shortDesc: '全真流式低延迟，L0–L2 秒回' },
    { id: 'free_first', label: '免费优先', shortDesc: 'L0–L2 优先 OpenCode 免费池，L3+ 用订阅' },
  ]);

  const ROUTING_POOL_STATE_META = Object.freeze({
    NORMAL: { label: '充裕', cls: 'is-normal' },
    CONSERVE: { label: '保护', cls: 'is-conserve' },
    CRITICAL: { label: '告急', cls: 'is-critical' },
    STANDBY: { label: '兜底', cls: 'is-standby' },
    EXHAUSTED: { label: '耗尽', cls: 'is-unavailable' },
    UNAVAILABLE: { label: '不可用', cls: 'is-unavailable' },
  });

  function getActiveRoutingStatus() {
    return usageData?.routingStatus || routingStatus || null;
  }

  function getRoutingPresetsList() {
    const srv = getActiveRoutingStatus()?.presets;
    return Array.isArray(srv) && srv.length ? srv : DEFAULT_ROUTING_PRESETS;
  }

  function getEffectiveRoutingPreset() {
    const raw = String(config?.autoRoutingPreset || getActiveRoutingStatus()?.preset || 'balanced').trim();
    return ['balanced', 'speed', 'free_first'].includes(raw) ? raw : 'balanced';
  }

  function getRoutingPresetMeta(presetId) {
    const id = String(presetId || '').trim();
    return (
      getRoutingPresetsList().find((p) => p.id === id) ||
      DEFAULT_ROUTING_PRESETS.find((p) => p.id === id) ||
      DEFAULT_ROUTING_PRESETS[0]
    );
  }

  function getRoutingPresetLabel(presetId) {
    return getRoutingPresetMeta(presetId)?.label || '均衡省额';
  }

  async function handleSwitchAutoRoutingPreset(presetId, { refreshUsage = false, silentToast = false } = {}) {
    const nextId = String(presetId || '').trim();
    if (!['balanced', 'speed', 'free_first'].includes(nextId)) return false;
    if (routingPresetBusy) return false;
    routingPresetBusy = true;
    try {
      const res = await apiPut('/api/agent-chat/config', { autoRoutingPreset: nextId });
      if (destroyed) return false;
      config = res?.config ? res.config : { ...(config || {}), autoRoutingPreset: nextId };
      if (res?.routingStatus && typeof res.routingStatus === 'object') {
        routingStatus = res.routingStatus;
        if (usageData) {
          usageData = { ...usageData, config, routingStatus: res.routingStatus };
        }
      } else {
        if (routingStatus && typeof routingStatus === 'object') {
          routingStatus = { ...routingStatus, preset: nextId };
        }
        if (usageData) {
          usageData = {
            ...usageData,
            config,
            ...(usageData.routingStatus
              ? { routingStatus: { ...usageData.routingStatus, preset: nextId } }
              : {}),
          };
        }
      }
      if (!silentToast) {
        toast(`已切换自动策略：${getRoutingPresetLabel(nextId)}`, 'ok');
      }
      if (pageMode === 'usage') {
        render({ preserveFocus: true });
      }
      if (refreshUsage && pageMode === 'usage') {
        await fetchUsage({ days: usageDays, silent: true });
      }
      return true;
    } catch (err) {
      if (!destroyed) toast(err?.message || '切换自动路由策略失败', 'danger');
      return false;
    } finally {
      routingPresetBusy = false;
    }
  }
  let aiEngineStatus = null;
  let roles = [];
  let models = [];
  let rooms = [];
  let activeRoomId = '';
  let messages = [];
  let activeSubagents = [];
  let contextStats = null;
  let artifacts = [];
  let roomArtifacts = [];
  let roomTodos = [];
  let todoQuickDraft = '';
  let todoSubmitting = false;
  let chatUploading = false;

  function createDefaultSchedDraft() {
    return {
      engine: 'local',
      name: '',
      goal: '',
      scheduleType: 'daily',
      freq: 'daily',
      kind: 'custom',
      cronExpr: '*/30 * * * *',
      intervalMinutes: '30',
      time: '09:00',
      date: tomorrowShanghaiYmd(),
      weekday: '1',
      targetType: 'room_message',
      roomId: activeRoomId || rooms[0]?.id || 'room-homelab-hub',
      roleId: 'chief',
      model: '',
      effort: 'medium',
      enabled: true,
    };
  }
  let schedFormDraft = createDefaultSchedDraft();

  // Tab 4: 🔌 MCP 底座接入 state
  let mcpLoading = false;
  let mcpError = '';
  let mcpData = null; // overview payload
  let mcpTokenName = '';
  let mcpTokenScopes = new Set(['read']);
  let mcpCreatingToken = false;
  let lastCreatedRawToken = '';
  let lastCreatedTokenName = '';
  let mcpConfirmDeleteTokenId = '';
  let mcpSavingServerId = '';
  let activeMcpDrawerRedraw = null;
  let mcpDomainFilter = 'all';
  let mcpScopeFilter = 'all';
  let mcpToolSearch = '';
  let mcpSelectedToolName = '';
  let mcpTestArgsText = '{}';
  let mcpTestingTool = false;
  let mcpTestResult = null;
  let mcpIconList = [];
  let mcpIconsLoaded = false;
  let mcpIconsLoadingPromise = null;
  let activeMcpRolePop = null;

  function roleMap() {
    const m = new Map();
    for (const r of roles) m.set(r.id, r);
    return m;
  }

  function activeRoom() {
    return getSubagentById(activeRoomId) || rooms.find((r) => r.id === activeRoomId) || rooms[0] || null;
  }

  function getRoomTypeForInspector(roomObj = activeRoom()) {
    if (isSubagentRoom(roomObj)) return 'subagent';
    if (isAssistantRoom(roomObj) || (!roomObj && activeRoomId === ASSISTANT_ROOM_ID) || roomObj?.id === ASSISTANT_ROOM_ID) {
      return 'assistant';
    }
    if (isDmRoom(roomObj)) return 'dm';
    return 'channel';
  }

  function getAllowedRightTabsForRoom(roomObj = activeRoom()) {
    const kind = getRoomTypeForInspector(roomObj);
    if (kind === 'assistant') return ['brain', 'tasks', 'artifacts', 'context'];
    if (kind === 'dm' || kind === 'subagent') return ['tasks', 'artifacts', 'context'];
    return ['members', 'tasks', 'artifacts', 'context'];
  }

  function ensureValidRightTabForRoom(roomObj = activeRoom()) {
    const kind = getRoomTypeForInspector(roomObj);
    const allowed = getAllowedRightTabsForRoom(roomObj);
    if (allowed.includes(rightTab)) return rightTab;
    if (kind === 'assistant') {
      rightTab = 'brain';
    } else if (kind === 'dm' || kind === 'subagent') {
      rightTab = 'tasks';
    } else {
      rightTab = 'members';
    }
    if (rightTab !== 'members') {
      inspectRoleId = '';
    }
    return rightTab;
  }

  function unmountBrainPane() {
    if (!brainPaneHandle) return;
    try {
      brainPaneHandle.destroy?.();
    } catch {
      // ignore
    }
    brainPaneHandle = null;
    brainPaneRoleId = '';
  }

  function resolveBrainRoleForRoom(roomObj = activeRoom()) {
    const kind = getRoomTypeForInspector(roomObj);
    if (kind === 'assistant') {
      return { roleId: 'chief', roleName: '小黑' };
    }
    if (kind === 'dm') {
      const dmRoleId = String(roomObj?.defaultRoleId || roomObj?.memberRoleIds?.[0] || 'chief').trim() || 'chief';
      const rObj = roles.find((r) => r.id === dmRoleId);
      const dmRoleName = String(rObj?.name || roomObj?.name || dmRoleId).replace(/^💬\s*/, '').trim();
      return { roleId: dmRoleId, roleName: dmRoleName };
    }
    return { roleId: 'chief', roleName: '小黑' };
  }

  function syncBrainPaneMount(scopeEl = hostEl) {
    const curRoom = activeRoom();
    const roomKind = getRoomTypeForInspector(curRoom);
    if (pageMode === 'chat' && roomKind === 'assistant' && rightTab === 'brain') {
      const brainHost = scopeEl?.querySelector?.('#acBrainPaneHost');
      if (brainHost) {
        const { roleId, roleName } = resolveBrainRoleForRoom(curRoom);
        unmountBrainPane();
        brainPaneRoleId = roleId;
        brainPaneHandle = mountAssistantBrainPane(brainHost, {
          roleId,
          roleName,
          toast,
          onOpenRoleMemories: (rid) => {
            ctx?.navigate?.('agent-settings', { section: 'roles', focusRoleId: rid || 'chief' });
          },
          onCountChange: (counts) => {
            if (destroyed || getRoomTypeForInspector(activeRoom()) !== 'assistant') return;
            const nextCount = Number(counts?.totalAttention ?? 0);
            brainAttentionCount = nextCount;
            const tabBtn = hostEl.querySelector('.ac-right-tabs [data-right-tab="brain"]');
            if (tabBtn) tabBtn.textContent = `记忆${nextCount > 0 ? `(${nextCount})` : ''}`;
          },
        });
      }
    } else {
      unmountBrainPane();
    }
  }

  function syncGlobalAiSummary() {
    if (!ctx?.store) return;
    const curState = ctx.store.get();
    const prev = curState.aiSummary || {};

    let runningCount = prev.runningCount ?? 0;
    if (pageMode === 'chat' || rooms.length > 0) {
      const roomsRun = rooms.reduce((acc, rm) => acc + Number(rm.runningCount || 0), 0);
      runningCount = Math.max(activeSubagents.length, roomsRun);
    }

    let schedulesLabel = prev.schedulesLabel ?? '';
    if (schedulesData?.summary) {
      const st = Number(schedulesData.summary.total || 0);
      const se = Number(schedulesData.summary.enabledCount || 0);
      schedulesLabel = st > 0 ? `${se}/${st}` : '';
    }

    let modelsLabel = prev.modelsLabel ?? '';
    const catSource = Array.isArray(usageData?.catalog) && usageData.catalog.length ? usageData.catalog : models;
    if (Array.isArray(catSource) && catSource.length > 0) {
      const avail = catSource.filter((m) => m.available !== false).length;
      modelsLabel = avail > 0 ? String(avail) : '';
    }

    const toolsCount = Number(
      mcpData?.stats?.toolsTotal || mcpData?.toolsCatalog?.length || prev.toolsCount || 42
    );

    if (
      prev.runningCount !== runningCount ||
      prev.schedulesLabel !== schedulesLabel ||
      prev.modelsLabel !== modelsLabel ||
      prev.toolsCount !== toolsCount
    ) {
      ctx.store.set({
        aiSummary: {
          runningCount,
          schedulesLabel,
          modelsLabel,
          toolsCount,
        },
      });
    }
  }

  function updateSidebarBadge() {
    syncGlobalAiSummary();
    const badge = document.querySelector('[data-nav-badge="agent-chat"]');
    if (!badge) return;
    const running = activeSubagents.length;
    if (running > 0) {
      badge.textContent = `${running} 运行中`;
      badge.style.display = '';
    } else {
      badge.style.display = 'none';
    }
  }

  function getRoomVisibleHistoryLimit(roomId = activeRoomId) {
    return visibleHistoryLimitByRoom.get(roomId) || DEFAULT_VISIBLE_HISTORY;
  }

  function handleExpandRoomHistory(mode = 'step') {
    if (!activeRoomId) return;
    const streamEl = hostEl.querySelector('#acStream');
    const prevScrollHeight = streamEl ? streamEl.scrollHeight : 0;
    const prevScrollTop = streamEl ? streamEl.scrollTop : 0;
    const curLimit = getRoomVisibleHistoryLimit(activeRoomId);
    const nextLimit = mode === 'all' ? Math.max(messages.length, 9999) : curLimit + EXPAND_HISTORY_STEP;
    visibleHistoryLimitByRoom.set(activeRoomId, nextLimit);
    updateChatStageInPlace({ forceStream: true, scrollBottom: false, stickIfNearBottom: false });
    if (streamEl) {
      const delta = streamEl.scrollHeight - prevScrollHeight;
      streamEl.scrollTop = Math.max(0, prevScrollTop + delta);
    }
  }

  function toggleLongMessageInPlace(msgId, triggerBtn = null) {
    if (!msgId) return;
    const willExpand = !expandedLongMsgIds.has(msgId);
    if (willExpand) expandedLongMsgIds.add(msgId);
    else expandedLongMsgIds.delete(msgId);
    const wrap = hostEl.querySelector(`[data-long-msg-wrap="${CSS.escape(msgId)}"]`);
    if (wrap) {
      wrap.classList.toggle('is-expanded', willExpand);
      wrap.classList.toggle('is-collapsed', !willExpand);
    }
    const btn = triggerBtn || hostEl.querySelector(`[data-toggle-long-msg="${CSS.escape(msgId)}"]`);
    if (btn) {
      const meta = btn.getAttribute('data-long-meta') || '';
      btn.setAttribute('aria-expanded', String(willExpand));
      btn.textContent = willExpand ? '收起正文 ⌃' : `展开全文（${meta}）⌄`;
      const bar = btn.closest('.ac-msg-collapse-bar');
      if (bar) bar.classList.toggle('is-expanded', willExpand);
    }
    if (!willExpand && wrap) {
      const msgEl = wrap.closest('.ac-msg');
      const streamEl = hostEl.querySelector('#acStream');
      if (msgEl && streamEl) {
        const msgRect = msgEl.getBoundingClientRect();
        const stRect = streamEl.getBoundingClientRect();
        if (msgRect.top < stRect.top) {
          msgEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
    }
  }

  function flashMessageInDom(targetMsgId, { useJumpHighlight = false } = {}) {
    if (!targetMsgId) return;
    let el = hostEl.querySelector(`[data-msg-id="${CSS.escape(targetMsgId)}"]`);
    if (!el && activeRoomId && Array.isArray(messages) && messages.length > 0) {
      const idx = messages.findIndex((m) => m.id === targetMsgId);
      if (idx >= 0) {
        let needsRerender = false;
        // If message sits inside a collapsed /clear segment, auto-reveal & expand that segment
        for (let i = idx + 1; i < messages.length; i += 1) {
          if (messages[i]?.senderType === 'divider') {
            if (ensureSegmentDividerVisible(messages[i].id)) {
              needsRerender = true;
            }
            if (!expandedSegmentIds.has(messages[i].id)) {
              expandedSegmentIds.add(messages[i].id);
              needsRerender = true;
            }
            break;
          }
        }
        const needed = messages.length - idx + 2;
        if (needed > getRoomVisibleHistoryLimit(activeRoomId)) {
          visibleHistoryLimitByRoom.set(activeRoomId, needed);
          needsRerender = true;
        }
        if (needsRerender) {
          updateChatStageInPlace({ forceStream: true, scrollBottom: false, stickIfNearBottom: false });
          el = hostEl.querySelector(`[data-msg-id="${CSS.escape(targetMsgId)}"]`);
        }
      }
    }
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const cls = useJumpHighlight ? 'ac-msg-jump-highlight' : 'flash';
      el.classList.remove('flash', 'ac-msg-jump-highlight');
      void el.offsetWidth;
      el.classList.add(cls);
      if (useJumpHighlight) {
        setTimeout(() => {
          el.classList.remove('ac-msg-jump-highlight');
        }, 2350);
      }
    }
  }

  function absorbRouteParams(rp) {
    if (!rp || typeof rp !== 'object') return false;
    let touched = false;
    if (rp.roomId) {
      pendingRoomId = String(rp.roomId);
      touched = true;
    }
    if (rp.jumpMsgId) {
      pendingJumpMsgId = String(rp.jumpMsgId);
      touched = true;
    }
    if (rp.draftAt) {
      pendingDraftAt = String(rp.draftAt);
      touched = true;
    }
    if (rp.draftText) {
      pendingDraftText = String(rp.draftText);
      composerText = pendingDraftText;
      touched = true;
    }
    if (rp.rightTab && ['tasks', 'artifacts', 'members', 'context', 'brain'].includes(String(rp.rightTab))) {
      rightTab = String(rp.rightTab);
      inspectorCollapsed = false;
      touched = true;
    }
    if (rp.focusComposer) {
      pendingFocusComposer = true;
      touched = true;
    }
    if (rp.openCreateRole) {
      pendingOpenCreateRole = true;
      touched = true;
    }
    if (rp.openCreateChannel) {
      pendingOpenCreateChannel = true;
      touched = true;
    }
    if (pageMode === 'settings') {
      if (rp.focusRoleId) {
        focusedRoleId = String(rp.focusRoleId);
        roleDetailDraft = null;
        roleDetailAvatarGroup = '全部';
        settingsTab = 'roles';
        touched = true;
      } else if (rp.section === 'roles' || rp.tab === 'roles') {
        settingsTab = 'roles';
        touched = true;
      } else if (rp.section === 'skills' || rp.tab === 'skills') {
        settingsTab = 'skills';
        touched = true;
      } else if (rp.section === 'engine' || rp.tab === 'engine' || rp.section === 'dsh' || rp.openDrawer === 'connection') {
        settingsTab = 'engine';
        touched = true;
      } else if (rp.section === 'mcp' || rp.tab === 'mcp') {
        settingsTab = 'mcp';
        touched = true;
      } else if (rp.section === 'proactive' || rp.tab === 'proactive') {
        settingsTab = 'proactive';
        touched = true;
      }
      if (rp.openCreateRole) {
        settingsTab = 'roles';
        touched = true;
      }
      if (rp.returnRoomId) {
        returnRoomId = String(rp.returnRoomId);
        touched = true;
      }
    }
    if (pageMode === 'usage') {
      if (rp.tab === 'quota' || rp.section === 'quota') {
        usageTab = 'quota';
        touched = true;
      } else if (rp.tab === 'models' || rp.section === 'models') {
        usageTab = 'models';
        touched = true;
      }
    }
    if (pageMode === 'chat' && rooms.length) {
      const targetRm = (pendingRoomId && rooms.find((r) => r.id === pendingRoomId)) || activeRoom();
      if (targetRm) ensureValidRightTabForRoom(targetRm);
    }
    return touched;
  }

  function stopPolling() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function clearSsePendingTimers() {
    if (sseRefetchTimer) {
      clearTimeout(sseRefetchTimer);
      sseRefetchTimer = null;
    }
    if (sseDeltaRafId !== null) {
      cancelAnimationFrame(sseDeltaRafId);
      sseDeltaRafId = null;
    }
  }

  function stopStreamRevealEngine({ clearSession = false } = {}) {
    if (revealRafId !== null) {
      cancelAnimationFrame(revealRafId);
      revealRafId = null;
    }
    revealStates.clear();
    if (clearSession) {
      sessionRunningMsgIds.clear();
      completedRevealIds.clear();
      userDetachedScroll = false;
    }
  }

  function stopThinkingClock() {
    if (thinkingClockTimer) {
      clearInterval(thinkingClockTimer);
      thinkingClockTimer = null;
    }
  }

  function syncScrollBottomPill() {
    const btn = hostEl.querySelector('#acScrollBottomBtn');
    const streamEl = hostEl.querySelector('#acStream');
    if (!btn || !streamEl) return;
    const dist = streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight;
    const hasStreaming =
      revealStates.size > 0 ||
      messages.some((m) => m.senderType === 'agent' && (m.status === 'queued' || m.status === 'running'));
    const shouldShow = (hasStreaming && dist > 84) || dist > 260;
    btn.classList.toggle('is-visible', shouldShow);
    btn.classList.toggle('is-streaming', hasStreaming);
    const lbl = btn.querySelector('.ac-sb-label');
    if (lbl) {
      lbl.textContent = hasStreaming ? '正在输出 · 回到底部' : '回到底部';
    }
  }

  function ensureThinkingClockRunning() {
    if (destroyed || pageMode !== 'chat') {
      stopThinkingClock();
      return;
    }
    const nodes = hostEl.querySelectorAll('.ac-thinking-stage[data-started-at]');
    if (!nodes.length) {
      stopThinkingClock();
      return;
    }
    if (thinkingClockTimer) return;
    thinkingClockTimer = setInterval(() => {
      if (destroyed || pageMode !== 'chat') {
        stopThinkingClock();
        return;
      }
      const liveNodes = hostEl.querySelectorAll('.ac-thinking-stage[data-started-at]');
      if (!liveNodes.length) {
        stopThinkingClock();
        return;
      }
      const now = Date.now();
      liveNodes.forEach((stageEl) => {
        const startMs = Number(stageEl.getAttribute('data-started-at') || 0);
        const timerEl = stageEl.querySelector('[data-live-timer]');
        if (timerEl && startMs > 0) {
          timerEl.textContent = fmtLiveThinkingSec(Math.max(0, now - startMs));
        }
      });
    }, 200);
  }

  function safeAdvanceCharLen(text, curLen, deltaChars) {
    const maxLen = text.length;
    let next = Math.min(maxLen, curLen + Math.max(1, deltaChars));
    if (next < maxLen) {
      const code = text.charCodeAt(next - 1);
      if (code >= 0xd800 && code <= 0xdbff) {
        next = Math.min(maxLen, next + 1);
      }
    }
    return next;
  }

  function patchMessageStreamDom(msgId, visibleText, { isRevealing = true } = {}) {
    const streamEl = hostEl.querySelector('#acStream');
    if (!streamEl) return false;
    const msgEl = streamEl.querySelector(`.ac-msg[data-msg-id="${CSS.escape(msgId)}"]`);
    if (!msgEl) return false;
    const bubbleEl = msgEl.querySelector('.ac-msg-bubble');
    if (!bubbleEl) return false;

    const thinkingEl = bubbleEl.querySelector('.ac-thinking-stage');
    if (thinkingEl) {
      thinkingEl.remove();
    }

    let textEl = bubbleEl.querySelector('.ac-msg-text');
    if (!textEl) {
      textEl = document.createElement('div');
      textEl.className = 'ac-msg-text';
      bubbleEl.appendChild(textEl);
    }

    const html = isRevealing
      ? renderStreamingMarkdownPreview(visibleText, { roles })
      : renderMarkdownLite(visibleText, { roles });
    textEl.innerHTML = html;
    textEl.classList.toggle('is-streaming-reveal', isRevealing);
    bubbleEl.classList.toggle('is-streaming-active', isRevealing);

    const msgObj = messages.find((x) => x.id === msgId);
    if (msgObj) {
      const nextStyle = classifyReplyStyle(msgObj, visibleText, roleMap().get(msgObj.roleId) || null);
      const prevKind = msgEl.getAttribute('data-reply-style') || '';
      if (prevKind && prevKind !== nextStyle.kind) {
        msgEl.classList.remove(`ac-reply-style-${prevKind}`);
        bubbleEl.classList.remove(`ac-reply-style-${prevKind}`);
        msgEl.classList.add(`ac-reply-style-${nextStyle.kind}`);
        bubbleEl.classList.add(`ac-reply-style-${nextStyle.kind}`);
        msgEl.setAttribute('data-reply-style', nextStyle.kind);
      }
    }

    textEl.querySelectorAll('[data-ac-copy]').forEach((btn) => {
      if (btn.dataset.copyBound) return;
      btn.dataset.copyBound = '1';
      btn.addEventListener('click', () => copyTextSafe(btn.getAttribute('data-ac-copy') || ''));
    });

    if (!userDetachedScroll) {
      streamEl.scrollTop = streamEl.scrollHeight;
    }
    syncScrollBottomPill();
    return true;
  }

  function finishStreamRevealNow(msgId) {
    const st = revealStates.get(msgId);
    if (!st) return;
    st.shownLen = st.targetText.length;
    st.isServerStreaming = false;
    revealStates.delete(msgId);
    completedRevealIds.add(msgId);
    sessionRunningMsgIds.delete(msgId);
    patchMessageStreamDom(msgId, st.targetText, { isRevealing: false });
    if (revealStates.size === 0 && revealRafId !== null) {
      cancelAnimationFrame(revealRafId);
      revealRafId = null;
    }
    if (!hasSilentStreamRenderBlocker()) {
      updateChatStageInPlace({ stickIfNearBottom: !userDetachedScroll, forceStream: true });
    }
    syncScrollBottomPill();
  }

  function tickStreamReveals(nowTs) {
    revealRafId = null;
    if (destroyed || pageMode !== 'chat' || revealStates.size === 0) return;

    let anyActive = false;
    const finishedIds = [];

    for (const [msgId, st] of revealStates.entries()) {
      const targetLen = st.targetText.length;
      const dt = Math.max(8, Math.min(48, nowTs - (st.lastFrameAt || nowTs - 16)));
      st.lastFrameAt = nowTs;
      const frameScale = dt / 16.67;

      if (st.shownLen < targetLen) {
        const remaining = targetLen - st.shownLen;
        let step;
        if (st.isServerStreaming) {
          step = Math.max(1, Math.ceil(remaining * 0.24 * frameScale));
        } else {
          const minFlow = Math.max(2, Math.ceil(targetLen / 82));
          step = Math.max(minFlow, Math.ceil((remaining * 0.105 + 1.5) * frameScale));
        }
        st.shownLen = safeAdvanceCharLen(st.targetText, st.shownLen, step);
        const isStillGoing = st.isServerStreaming || st.shownLen < targetLen;
        patchMessageStreamDom(msgId, st.targetText.slice(0, st.shownLen), { isRevealing: isStillGoing });
      }

      if (st.shownLen >= targetLen && !st.isServerStreaming) {
        finishedIds.push(msgId);
      } else {
        anyActive = true;
      }
    }

    for (const fid of finishedIds) {
      const st = revealStates.get(fid);
      revealStates.delete(fid);
      completedRevealIds.add(fid);
      sessionRunningMsgIds.delete(fid);
      if (st) {
        patchMessageStreamDom(fid, st.targetText, { isRevealing: false });
      }
    }

    if (finishedIds.length > 0 && revealStates.size === 0 && !hasSilentStreamRenderBlocker()) {
      updateChatStageInPlace({ stickIfNearBottom: !userDetachedScroll, forceStream: true });
    }

    if (anyActive && revealStates.size > 0) {
      revealRafId = requestAnimationFrame(tickStreamReveals);
    }
    syncScrollBottomPill();
  }

  function feedStreamReveal(msgId, fullText, { isServerStreaming = false } = {}) {
    if (!msgId || typeof fullText !== 'string') return;
    const clean = fullText;
    if (!clean.trim() || isPlaceholderStreamingText(clean)) return;

    const existing = revealStates.get(msgId);
    if (existing) {
      existing.targetText = clean;
      existing.isServerStreaming = Boolean(isServerStreaming);
      if (existing.shownLen > clean.length) existing.shownLen = clean.length;
    } else {
      revealStates.set(msgId, {
        targetText: clean,
        shownLen: 0,
        isServerStreaming: Boolean(isServerStreaming),
        startedAt: performance.now(),
        lastFrameAt: performance.now(),
      });
    }

    if (revealRafId === null) {
      revealRafId = requestAnimationFrame(tickStreamReveals);
    }
  }

  function hasSilentStreamRenderBlocker() {
    const activeEl = document.activeElement;
    const streamElNow = hostEl.querySelector('#acStream');
    const hasOpenSelectInStream =
      Boolean(document.querySelector('.unified-select-menu')) ||
      Boolean(activeEl && streamElNow && streamElNow.contains(activeEl) && activeEl.tagName === 'SELECT');
    return hasOpenSelectInStream || Boolean(editingHeaderRoomId) || Boolean(editingSpawnCardKey);
  }

  function getDmRoleIdFromRoom(room) {
    if (!room || !isDmRoom(room)) return '';
    const sg = String(room.sessionGroupId || '').trim();
    return String(
      room.dmRoleId ||
        room.targetRoleId ||
        room.defaultRoleId ||
        (sg.startsWith('room-dm-') ? sg.slice('room-dm-'.length) : '') ||
        (Array.isArray(room.members) && room.members.length === 1 ? room.members[0] : '') ||
        (Array.isArray(room.memberRoleIds) && room.memberRoleIds.length === 1 ? room.memberRoleIds[0] : '') ||
        (String(room.id || '').startsWith('room-dm-')
          ? String(room.id).slice('room-dm-'.length).split('--')[0].split('-sess-')[0].split('-s-')[0]
          : '')
    ).trim();
  }

  function getRoomSessionGroupId(room) {
    if (!room) return '';
    if (room.sessionGroupId) return String(room.sessionGroupId).trim();
    if (isAssistantRoom(room) || room.id === ASSISTANT_ROOM_ID) return ASSISTANT_SESSION_GROUP_ID;
    if (isDmRoom(room)) {
      const rid = getDmRoleIdFromRoom(room);
      return rid ? `room-dm-${rid}` : '';
    }
    return '';
  }

  function resetBtwState() {
    btwOpen = false;
    btwMessages = [];
    btwBusy = false;
    btwDraft = '';
  }

  function syncLeftRailEnhancements() {
    if (destroyed || typeof document === 'undefined') return;
    const chatCore = document.querySelector('.sidebar-chat-core');
    if (chatCore) {
      let searchBtn = document.getElementById('acSidebarSearchBtn');
      if (!searchBtn) {
        searchBtn = document.createElement('button');
        searchBtn.type = 'button';
        searchBtn.id = 'acSidebarSearchBtn';
        searchBtn.className = 'ac-sb-search-trigger';
        searchBtn.title = '搜索历史对话（含已归档会话）';
        searchBtn.innerHTML = `${AC_ICONS.search}<span class="ac-sb-search-label">搜索历史对话…</span><kbd class="ac-sb-search-kbd">⌘K</kbd>`;
        chatCore.insertBefore(searchBtn, chatCore.firstChild);
      }
      if (!searchBtn.dataset.acSearchBound) {
        searchBtn.dataset.acSearchBound = '1';
        searchBtn.addEventListener('click', () => {
          openHistorySearchModal();
        });
      }
    }

    const curRoom = activeRoom();
    const effectiveRoom = getEffectiveParentRoom(curRoom) || curRoom;
    const inAsstNow =
      pageMode === 'chat' && (isAssistantRoom(effectiveRoom) || effectiveRoom?.id === ASSISTANT_ROOM_ID);
    const inDmNow = pageMode === 'chat' && isDmRoom(effectiveRoom);
    const curDmRoleId = inDmNow ? getDmRoleIdFromRoom(effectiveRoom) : '';

    // Highlight 小黑助手 even when viewing a secondary/archived assistant session or its subagent + show subtle active session count badge
    const asstBtn = document.getElementById('navChatAssistantMain');
    if (asstBtn) {
      if (pageMode === 'chat') {
        asstBtn.classList.toggle('active', inAsstNow);
      }
      const activeAsstCount = rooms.filter((r) => isAssistantRoom(r) && !isSubagentRoom(r) && !r.archived).length;
      let countBadge = asstBtn.querySelector('#acSidebarAsstSessCount');
      if (activeAsstCount > 1) {
        if (!countBadge) {
          countBadge = document.createElement('span');
          countBadge.id = 'acSidebarAsstSessCount';
          countBadge.className = 'ac-sb-sess-count mono';
          const col = asstBtn.querySelector('.chat-hero-col');
          if (col) col.appendChild(countBadge);
          else asstBtn.appendChild(countBadge);
        }
        countBadge.textContent = `${activeAsstCount} 会话`;
        countBadge.title = `当前有 ${activeAsstCount} 个活跃小黑会话`;
        countBadge.style.display = '';
      } else if (countBadge) {
        countBadge.style.display = 'none';
      }
    }

    // Highlight matching 角色私聊 entry in Left Rail even when viewing a secondary, archived, or subagent DM session
    if (pageMode === 'chat' && inDmNow && curDmRoleId) {
      document.querySelectorAll('.sidebar-dm-role-row').forEach((row) => {
        const rid = row.getAttribute('data-dm-role-row') || '';
        row.classList.toggle('active', rid === curDmRoleId);
      });
    }
  }

  function broadcastChannelsSync(source = 'agent-chat') {
    const curRoom = activeRoom();
    const topLevelRooms = rooms.filter((r) => !isSubagentRoom(r));
    const effectiveRoom = getEffectiveParentRoom(curRoom) || curRoom;
    const reportedActiveId = isSubagentRoom(curRoom)
      ? curRoom.parentRoomId || activeSubagentParentId || ASSISTANT_ROOM_ID
      : activeRoomId;
    if (effectiveRoom && !isSubagentRoom(effectiveRoom) && !effectiveRoom.archived) {
      const sg = getRoomSessionGroupId(effectiveRoom);
      if (sg) lastActiveSessionByGroup.set(sg, effectiveRoom.id);
    }
    if (ctx?.store) {
      ctx.store.set({
        channelsList: topLevelRooms,
        rolesList: roles,
        ...(reportedActiveId ? { activeChannelId: reportedActiveId } : {}),
      });
    }
    window.dispatchEvent(
      new CustomEvent('homenet:channels-sync', {
        detail: {
          rooms: topLevelRooms,
          roles,
          activeRoomId: reportedActiveId,
          source,
        },
      })
    );
    requestAnimationFrame(() => syncLeftRailEnhancements());
  }

  function syncRoomsFromSpawnedMessages(msgList = []) {
    let roomsTouched = false;
    let missingRoomDetected = false;
    for (const m of msgList) {
      const sc = m?.spawnedChannel;
      if (!sc || !sc.roomId) continue;
      const idx = rooms.findIndex((r) => r.id === sc.roomId);
      if (idx >= 0) {
        const cur = rooms[idx];
        const nextName = sc.name || cur.name;
        const nextRun = sc.runningCount ?? cur.runningCount ?? 0;
        const nextPend = sc.pendingApprovalCount ?? cur.pendingApprovalCount ?? 0;
        const nextMsgCnt = sc.messageCount ?? cur.messageCount ?? 0;
        const nextPrev = sc.lastMessagePreview ?? cur.lastMessagePreview ?? '';
        const nextArch = sc.archived !== undefined ? Boolean(sc.archived) : Boolean(cur.archived);
        if (
          cur.name !== nextName ||
          cur.runningCount !== nextRun ||
          cur.pendingApprovalCount !== nextPend ||
          cur.messageCount !== nextMsgCnt ||
          cur.lastMessagePreview !== nextPrev ||
          Boolean(cur.archived) !== nextArch
        ) {
          rooms[idx] = {
            ...cur,
            name: nextName,
            runningCount: nextRun,
            pendingApprovalCount: nextPend,
            messageCount: nextMsgCnt,
            lastMessagePreview: nextPrev,
            archived: nextArch,
            updatedAt: sc.updatedAt || cur.updatedAt,
          };
          roomsTouched = true;
        }
      } else if (sc.exists !== false) {
        rooms = [
          ...rooms,
          normalizeRoomContract({
            id: sc.roomId,
            name: sc.name || '协同频道',
            topic: sc.reason || '主助理自动派生的多角色协同频道',
            kind: 'channel',
            origin: 'assistant_spawn',
            parentRoomId: ASSISTANT_ROOM_ID,
            spawnedByMsgId: m.id,
            archived: Boolean(sc.archived),
            pinned: false,
            members: Array.isArray(sc.memberRoleIds) ? sc.memberRoleIds : [],
            memberRoleIds: Array.isArray(sc.memberRoleIds) ? sc.memberRoleIds : [],
            runningCount: Number(sc.runningCount || 0),
            pendingApprovalCount: Number(sc.pendingApprovalCount || 0),
            messageCount: Number(sc.messageCount || 0),
            lastMessagePreview: sc.lastMessagePreview || '',
            updatedAt: sc.updatedAt || m.updatedAt || m.createdAt,
          }),
        ];
        roomsTouched = true;
        missingRoomDetected = true;
      }
    }
    if (roomsTouched) {
      broadcastChannelsSync('agent-chat');
      syncGlobalAiSummary();
    }
    if (missingRoomDetected) {
      apiGet('/api/agent-chat/bootstrap')
        .then((boot) => {
          if (destroyed || !Array.isArray(boot?.rooms)) return;
          rooms = normalizeRoomsList(boot.rooms);
          broadcastChannelsSync('agent-chat');
          syncGlobalAiSummary();
        })
        .catch(() => {});
    }
  }

  async function handlePatchRoom(targetRoomId, patch, toastMsg = '') {
    if (!targetRoomId || renamingBusy) return null;
    renamingBusy = true;
    try {
      const updated = await patchChannelRoom(targetRoomId, patch);
      if (destroyed) return null;
      if (updated) {
        const idx = rooms.findIndex((r) => r.id === updated.id);
        if (idx >= 0) {
          rooms[idx] = { ...rooms[idx], ...updated };
        } else {
          rooms = [...rooms, updated];
        }
        messages = messages.map((m) => {
          if (m?.spawnedChannel?.roomId === updated.id) {
            return {
              ...m,
              spawnedChannel: {
                ...m.spawnedChannel,
                name: updated.name || m.spawnedChannel.name,
                archived: Boolean(updated.archived),
              },
            };
          }
          return m;
        });
      }
      editingHeaderRoomId = '';
      editingHeaderDraftName = '';
      editingSpawnCardKey = '';
      editingSpawnDraftName = '';
      broadcastChannelsSync('agent-chat');
      syncGlobalAiSummary();
      if (toastMsg) toast(toastMsg, 'ok');
      render({ preserveFocus: false });
      return updated;
    } catch (err) {
      if (!destroyed) toast(err?.message || '更新频道失败', 'danger');
      return null;
    } finally {
      renamingBusy = false;
    }
  }

  function schedulePoll() {
    stopPolling();
    if (destroyed || pageMode !== 'chat' || !activeRoomId) return;
    const hasActive =
      activeSubagents.length > 0 ||
      messages.some(
        (m) =>
          m.status === 'queued' ||
          m.status === 'running' ||
          Number(m.spawnedChannel?.runningCount || 0) > 0
      );
    const delay = sseConnected
      ? document.hidden
        ? 60000
        : hasActive
          ? 15000
          : 45000
      : document.hidden
        ? 12000
        : hasActive
          ? 1800
          : 8000;
    pollTimer = setTimeout(async () => {
      if (destroyed) return;
      await fetchRoomMessages({ silent: true, scrollBottom: false });
      schedulePoll();
    }, delay);
  }

  async function markRoomRead(roomId) {
    if (!roomId || destroyed) return;
    let touched = false;
    rooms = rooms.map((r) => {
      if (r.id === roomId && Number(r.unreadCount || 0) > 0) {
        touched = true;
        return { ...r, unreadCount: 0 };
      }
      return r;
    });
    if (touched) {
      broadcastChannelsSync('agent-chat');
    }
    try {
      await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(roomId)}/read`, {});
    } catch {
      // ignore non-fatal mark-read network errors
    }
  }

  async function selectChannelInPlace(
    targetRoomId,
    {
      jumpMsgId = '',
      focusComposer = false,
      roomObj = null,
      expandSegmentDividerId = '',
      useJumpHighlight = false,
      restoreScrollTop = null,
    } = {}
  ) {
    if (!targetRoomId || pageMode !== 'chat') return;
    if (roomObj && typeof roomObj === 'object') {
      const normIncoming = normalizeRoomContract({ ...roomObj, id: targetRoomId });
      if (normIncoming) {
        if (isSubagentRoom(normIncoming)) {
          upsertSubagentRoom(normIncoming);
        } else {
          const existingIdx = rooms.findIndex((r) => r.id === targetRoomId);
          if (existingIdx >= 0) rooms[existingIdx] = { ...rooms[existingIdx], ...normIncoming };
          else rooms = [...rooms, normIncoming];
        }
      }
    }
    if (!rooms.some((r) => r.id === targetRoomId) && !getSubagentById(targetRoomId)) {
      try {
        const boot = await apiGet('/api/agent-chat/bootstrap');
        if (destroyed) return;
        if (boot?.subagentsByParent) {
          hydrateSubagentsByParent(boot.subagentsByParent);
        }
        if (Array.isArray(boot?.rooms)) {
          const bootList = normalizeRoomsList(boot.rooms);
          // Preserve any cached archived rooms that aren't in default bootstrap
          const bootIds = new Set(bootList.map((r) => r.id));
          const extraCached = rooms.filter((r) => !bootIds.has(r.id) && !isSubagentRoom(r));
          rooms = [...bootList, ...extraCached];
        }
      } catch {
        // ignore bootstrap refresh failure
      }
    }
    const changed = activeRoomId !== targetRoomId;
    activeRoomId = targetRoomId;
    const nextActiveRoom = activeRoom();
    if (isSubagentRoom(nextActiveRoom)) {
      if (nextActiveRoom.parentRoomId) {
        activeSubagentParentId = nextActiveRoom.parentRoomId;
        collapsedSubagentParents.delete(nextActiveRoom.parentRoomId);
        expandedSubagentParents.add(nextActiveRoom.parentRoomId);
      }
      unreadDoneSubagentIds.delete(targetRoomId);
    } else {
      activeSubagentParentId = '';
    }
    ensureValidRightTabForRoom(nextActiveRoom);
    if (getRoomTypeForInspector(nextActiveRoom) !== 'assistant' || rightTab !== 'brain') {
      unmountBrainPane();
    }
    // Optimistically zero unread badge on target room immediately
    if (!isSubagentRoom(nextActiveRoom)) {
      rooms = rooms.map((r) => (r.id === targetRoomId ? { ...r, unreadCount: 0 } : r));
    }
    if (changed) {
      clearSsePendingTimers();
      stopStreamRevealEngine({ clearSession: true });
      stopThinkingClock();
      messages = [];
      roomTodos = [];
      roomArtifacts = [];
      activeSubagents = [];
      contextStats = null;
      replyToMessages = [];
      editingHeaderRoomId = '';
      editingHeaderDraftName = '';
      editingSpawnCardKey = '';
      inspectRoleId = '';
      highlightedCtxRoleId = '';
      roomSwapAnimPending = true;
      composerText = '';
      composerHtml = '';
      composerAttachments = [];
      mentionOpen = false;
      skillMenuOpen = false;
      sessionPopOpen = false;
      expandedSegmentIds.clear();
      completedAlertSessionIds.delete(targetRoomId);
      visibleSegmentCountByRoom.set(targetRoomId, 1);
      if (expandSegmentDividerId) expandedSegmentIds.add(expandSegmentDividerId);
      resetBtwState();
      broadcastChannelsSync('agent-chat');
      const shouldScrollToEnd = !jumpMsgId && restoreScrollTop === null;
      await fetchRoomMessages({ silent: false, scrollBottom: shouldScrollToEnd, markRead: true });
      if (expandSegmentDividerId && ensureSegmentDividerVisible(expandSegmentDividerId)) {
        updateChatStageInPlace({ forceStream: true, scrollBottom: false, stickIfNearBottom: false });
      }
      if (typeof restoreScrollTop === 'number' && Number.isFinite(restoreScrollTop)) {
        const applySavedScroll = () => {
          const sEl = hostEl.querySelector('#acStream');
          if (sEl) sEl.scrollTop = restoreScrollTop;
        };
        applySavedScroll();
        requestAnimationFrame(applySavedScroll);
      }
      schedulePoll();
    } else {
      let segChanged = false;
      if (expandSegmentDividerId) {
        if (ensureSegmentDividerVisible(expandSegmentDividerId)) segChanged = true;
        if (!expandedSegmentIds.has(expandSegmentDividerId)) {
          expandedSegmentIds.add(expandSegmentDividerId);
          segChanged = true;
        }
      }
      if (segChanged) {
        updateChatStageInPlace({ forceStream: true, scrollBottom: false, stickIfNearBottom: false });
      }
      broadcastChannelsSync('agent-chat');
      markRoomRead(targetRoomId);
    }
    if (focusComposer) {
      focusRichComposerEnd(hostEl.querySelector('#acComposer'));
    }
    if (jumpMsgId) {
      requestAnimationFrame(() => flashMessageInDom(jumpMsgId, { useJumpHighlight }));
    }
  }

  async function enterSubagentView(subagentId, { focusComposer = false, roomObj = null } = {}) {
    const cleanId = String(subagentId || '').trim();
    if (!cleanId || pageMode !== 'chat') return;
    const curRm = activeRoom();
    if (curRm && !isSubagentRoom(curRm)) {
      const curStream = hostEl.querySelector('#acStream');
      if (curStream) {
        parentScrollMemory.set(curRm.id, curStream.scrollTop);
      }
    }
    const existingSub = roomObj
      ? upsertSubagentRoom({ ...roomObj, id: cleanId, kind: 'subagent' })
      : getSubagentById(cleanId);
    const parentId =
      existingSub?.parentRoomId ||
      (curRm && !isSubagentRoom(curRm) ? curRm.id : activeSubagentParentId) ||
      '';
    if (parentId) {
      activeSubagentParentId = parentId;
      collapsedSubagentParents.delete(parentId);
      expandedSubagentParents.add(parentId);
    }
    unreadDoneSubagentIds.delete(cleanId);
    const subStub = existingSub || {
      id: cleanId,
      kind: 'subagent',
      parentRoomId: parentId,
      name: '子代理',
      subagentSource: 'kuro_native',
      subagentState: 'standby',
    };
    await selectChannelInPlace(cleanId, { roomObj: subStub, focusComposer });
  }

  async function returnToParentRoom() {
    const curRm = activeRoom();
    const targetParentId =
      (isSubagentRoom(curRm) ? curRm.parentRoomId : '') ||
      activeSubagentParentId ||
      ASSISTANT_ROOM_ID;
    let resolvedParent = rooms.find((r) => r.id === targetParentId) || null;
    if (!resolvedParent) {
      resolvedParent =
        rooms.find((r) => isAssistantRoom(r) && !r.archived) ||
        rooms.find((r) => !r.archived) ||
        rooms[0] ||
        null;
      if (resolvedParent && targetParentId && resolvedParent.id !== targetParentId) {
        toast('原父会话已不可用，已返回活跃会话', 'info');
      }
    }
    const nextId = resolvedParent?.id || ASSISTANT_ROOM_ID;
    const savedScroll = parentScrollMemory.has(nextId) ? parentScrollMemory.get(nextId) : null;
    await selectChannelInPlace(nextId, {
      focusComposer: false,
      roomObj: resolvedParent,
      restoreScrollTop: savedScroll,
    });
  }

  async function applyPendingChatNavigation() {
    if (pageMode !== 'chat') return;
    let switchedRoom = false;
    if (pendingRoomId) {
      if (!rooms.some((r) => r.id === pendingRoomId)) {
        try {
          const boot = await apiGet('/api/agent-chat/bootstrap');
          if (!destroyed && Array.isArray(boot?.rooms)) {
            rooms = normalizeRoomsList(boot.rooms);
          }
        } catch {
          // ignore
        }
      }
      if (rooms.some((r) => r.id === pendingRoomId) && activeRoomId !== pendingRoomId) {
        activeRoomId = pendingRoomId;
        ensureValidRightTabForRoom(activeRoom());
        if (getRoomTypeForInspector(activeRoom()) !== 'assistant' || rightTab !== 'brain') {
          unmountBrainPane();
        }
        replyToMessages = [];
        editingHeaderRoomId = '';
        editingHeaderDraftName = '';
        editingSpawnCardKey = '';
        inspectRoleId = '';
        highlightedCtxRoleId = '';
        composerText = '';
        composerHtml = '';
        composerAttachments = [];
        mentionOpen = false;
        skillMenuOpen = false;
        sessionPopOpen = false;
        expandedSegmentIds.clear();
        visibleSegmentCountByRoom.set(activeRoomId, 1);
        resetBtwState();
        roomSwapAnimPending = true;
        switchedRoom = true;
      }
    }
    pendingRoomId = '';

    const targetJumpId = pendingJumpMsgId;
    pendingJumpMsgId = '';

    if (switchedRoom) {
      broadcastChannelsSync('agent-chat');
      await fetchRoomMessages({ silent: false, scrollBottom: !targetJumpId });
      schedulePoll();
    }
    if (pendingOpenCreateChannel) {
      pendingOpenCreateChannel = false;
      openCreateRoomModal();
    }
    if (pendingDraftAt) {
      const handle = pendingDraftAt;
      pendingDraftAt = '';
      insertAtText(handle);
    } else if (pendingFocusComposer) {
      pendingFocusComposer = false;
      const ta = hostEl.querySelector('#acComposer');
      if (ta) {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
    }
    if (targetJumpId) {
      requestAnimationFrame(() => flashMessageInDom(targetJumpId));
    }
  }

  async function fetchBootstrap({ silent = false } = {}) {
    if (!silent) {
      loading = true;
      loadError = '';
      render();
    }
    try {
      const data = await apiGet('/api/agent-chat/bootstrap');
      if (destroyed) return;
      config = data.config || {};
      if (data.routingStatus && typeof data.routingStatus === 'object') {
        routingStatus = data.routingStatus;
      }
      connection = data.connection || { mode: 'demo', connected: false };
      aiEngineStatus = data.aiEngineStatus || null;
      if (aiEngineStatus && ctx?.store) {
        ctx.store.set({ aiEngineStatus });
      }
      roles = Array.isArray(data.roles) ? data.roles : [];
      models = Array.isArray(data.models) ? data.models : [];
      if (data.subagentsByParent && typeof data.subagentsByParent === 'object') {
        hydrateSubagentsByParent(data.subagentsByParent);
      }
      rooms = normalizeRoomsList(data.rooms);
      if (Array.isArray(data.skills)) {
        skillsList = data.skills.map(normalizeServerSkill).filter(Boolean);
        skillsLoaded = true;
        syncRolesSkillsFromSkillsList();
      } else if (!skillsLoaded) {
        fetchSkills({ silent: true });
      }
      const storePreferredId = ctx?.store?.get?.()?.activeChannelId || '';
      if (pendingRoomId && rooms.some((r) => r.id === pendingRoomId)) {
        activeRoomId = pendingRoomId;
        pendingRoomId = '';
      } else if (activeRoomId && rooms.some((r) => r.id === activeRoomId)) {
        // keep current activeRoomId
      } else if (storePreferredId && rooms.some((r) => r.id === storePreferredId)) {
        activeRoomId = storePreferredId;
      } else {
        const asstId = data.assistantRoomId || ASSISTANT_ROOM_ID;
        activeRoomId =
          rooms.find((r) => r.id === asstId)?.id ||
          data.defaultRoomId ||
          rooms[0]?.id ||
          ASSISTANT_ROOM_ID;
      }
      ensureValidRightTabForRoom(activeRoom());
      if (getRoomTypeForInspector(activeRoom()) !== 'assistant' || rightTab !== 'brain') {
        unmountBrainPane();
      }
      loading = false;
      broadcastChannelsSync('agent-chat');
      syncGlobalAiSummary();

      if (pageMode === 'chat') {
        const jumpId = pendingJumpMsgId;
        pendingJumpMsgId = '';
        if (activeRoomId) {
          await fetchRoomMessages({ silent: false, scrollBottom: !jumpId });
        } else {
          render();
        }
        if (pendingOpenCreateChannel) {
          pendingOpenCreateChannel = false;
          openCreateRoomModal();
        }
        if (pendingDraftAt) {
          const handle = pendingDraftAt;
          pendingDraftAt = '';
          insertAtText(handle);
        } else if (pendingFocusComposer) {
          pendingFocusComposer = false;
          hostEl.querySelector('#acComposer')?.focus();
        }
        if (jumpId) {
          requestAnimationFrame(() => flashMessageInDom(jumpId));
        }
        schedulePoll();
      } else {
        render({ preserveFocus: silent });
      }

      if (pendingOpenCreateRole) {
        pendingOpenCreateRole = false;
        openCreateRoleModal();
      }
    } catch (err) {
      if (destroyed) return;
      loading = false;
      loadError = err?.message || '加载 Chat 工作空间失败';
      render();
    }
  }

  async function fetchRoomMessages({ silent = false, scrollBottom = false, markRead = null } = {}) {
    if (!activeRoomId || destroyed) return;
    if (fetchingRoomMsgs) {
      refetchRoomMsgsQueued = {
        silent: refetchRoomMsgsQueued ? refetchRoomMsgsQueued.silent && silent : silent,
        scrollBottom: Boolean(refetchRoomMsgsQueued?.scrollBottom || scrollBottom),
        markRead:
          markRead !== null
            ? Boolean(markRead)
            : refetchRoomMsgsQueued?.markRead !== undefined
              ? refetchRoomMsgsQueued.markRead
              : null,
      };
      return roomMsgsInflightPromise || undefined;
    }

    const reqRoomId = activeRoomId;
    const isVisibleActive = pageMode === 'chat' && document.visibilityState === 'visible';
    const shouldMarkRead = markRead !== null ? Boolean(markRead) : isVisibleActive && !silent;
    fetchingRoomMsgs = true;

    const runPromise = (async () => {
      try {
        const qs = shouldMarkRead ? '?markRead=1' : '';
        const data = await apiGet(`/api/agent-chat/rooms/${encodeURIComponent(reqRoomId)}/messages${qs}`);
        if (destroyed || reqRoomId !== activeRoomId) return;
        const nextMsgs = Array.isArray(data.messages) ? data.messages : [];
        const prevCount = messages.length;
        const prevRunningIds = new Set(
          messages
            .filter((m) => m.senderType === 'agent' && (m.status === 'queued' || m.status === 'running'))
            .map((m) => m.id)
        );
        const finishedAgentReply = nextMsgs.some(
          (m) =>
            m.senderType === 'agent' &&
            m.status !== 'queued' &&
            m.status !== 'running' &&
            (prevRunningIds.has(m.id) || (prevCount > 0 && !messages.some((pm) => pm.id === m.id)))
        );
        const roomHadUnread = Number(data.room?.unreadCount || 0) > 0;
        const autoMarkNow = isVisibleActive && !shouldMarkRead && (finishedAgentReply || nextMsgs.length > prevCount || roomHadUnread);
        if (data.room) {
          const isIncomingSub = data.room.kind === 'subagent';
          const existingRm = isIncomingSub
            ? getSubagentById(data.room.id) || {}
            : rooms.find((r) => r.id === data.room.id) || {};
          const computedRunning = nextMsgs.filter(
            (m) => m.senderType === 'agent' && (m.status === 'queued' || m.status === 'running')
          ).length;
          const computedPending = nextMsgs.filter(
            (m) =>
              m.senderType === 'agent' &&
              (m.status === 'approval_required' || m.approval?.state === 'pending')
          ).length;
          const mergedRoom = normalizeRoomContract({
            ...existingRm,
            ...data.room,
            runningCount: data.room.runningCount ?? computedRunning,
            pendingApprovalCount: data.room.pendingApprovalCount ?? computedPending,
            unreadCount: shouldMarkRead || autoMarkNow ? 0 : Number(data.room.unreadCount ?? 0),
          });
          if (mergedRoom) {
            if (isSubagentRoom(mergedRoom)) {
              upsertSubagentRoom(mergedRoom);
              if (mergedRoom.parentRoomId) activeSubagentParentId = mergedRoom.parentRoomId;
            } else {
              const idx = rooms.findIndex((r) => r.id === mergedRoom.id);
              if (idx >= 0) rooms[idx] = mergedRoom;
              else rooms = [...rooms, mergedRoom];
            }
          }
        }
        if (data.parentRoom && typeof data.parentRoom === 'object') {
          const normParent = normalizeRoomContract(data.parentRoom);
          if (normParent && normParent.id && !isSubagentRoom(normParent)) {
            const pidx = rooms.findIndex((r) => r.id === normParent.id);
            if (pidx >= 0) rooms[pidx] = { ...rooms[pidx], ...normParent };
            else rooms = [...rooms, normParent];
            activeSubagentParentId = normParent.id;
          }
        }
        if (Array.isArray(data.subagents)) {
          setSubagentsForParent(reqRoomId, data.subagents);
        } else if (Array.isArray(data.siblingSubagents)) {
          const sibParentId =
            data.parentRoom?.id ||
            data.room?.parentRoomId ||
            activeSubagentParentId ||
            '';
          if (sibParentId) setSubagentsForParent(sibParentId, data.siblingSubagents);
        } else if (isSingleChatParentRoom(activeRoom()) && !subagentsByParent.has(reqRoomId)) {
          apiGet(`/api/agent-chat/rooms/${encodeURIComponent(reqRoomId)}/subagents`)
            .then((sRes) => {
              if (destroyed || !Array.isArray(sRes?.subagents)) return;
              setSubagentsForParent(reqRoomId, sRes.subagents);
              refreshSessionRailDom();
              if (activeRoomId === reqRoomId && pageMode === 'chat') {
                updateChatStageInPlace({ scrollBottom: false, stickIfNearBottom: false });
              }
            })
            .catch(() => {});
        }
        if (autoMarkNow) {
          markRoomRead(activeRoomId);
        }

        // Track messages observed running in this session so freshly finished DSH replies stream smoothly
        for (const m of nextMsgs) {
          if (m.senderType !== 'agent') continue;
          if (m.status === 'queued' || m.status === 'running') {
            sessionRunningMsgIds.add(m.id);
            completedRevealIds.delete(m.id);
          } else if (
            m.status === 'completed' &&
            sessionRunningMsgIds.has(m.id) &&
            !completedRevealIds.has(m.id) &&
            !isPlaceholderStreamingText(m.content)
          ) {
            const legacy = extractLegacyPanelSnapshot(m.content || '');
            const cleanFinal = legacy ? legacy.cleanedContent : m.content || '';
            if (cleanFinal && cleanFinal.trim()) {
              feedStreamReveal(m.id, cleanFinal, { isServerStreaming: false });
            }
          } else if (m.status !== 'completed') {
            revealStates.delete(m.id);
            sessionRunningMsgIds.delete(m.id);
          }
        }

        messages = nextMsgs;
        activeSubagents = Array.isArray(data.activeSubagents) ? data.activeSubagents : [];
        contextStats = data.contextStats || null;
        artifacts = Array.isArray(data.artifacts) ? data.artifacts : [];
        if (Array.isArray(data.todos)) {
          roomTodos = data.todos;
        } else if (!silent) {
          apiGet(`/api/agent-chat/rooms/${encodeURIComponent(activeRoomId)}/todos`)
            .then((tRes) => {
              if (!destroyed && reqRoomId === activeRoomId && Array.isArray(tRes?.todos)) {
                roomTodos = tRes.todos;
                if (pageMode === 'chat' && rightTab === 'tasks') render({ preserveFocus: true });
              }
            })
            .catch(() => {});
        }
        if (!silent || rightTab === 'artifacts') {
          fetchRoomArtifacts(activeRoomId);
        }
        syncRoomsFromSpawnedMessages(nextMsgs);
        broadcastChannelsSync('agent-chat');
        updateSidebarBadge();
        refreshSessionRailDom();

        // Mode guard: only render chat stream when in chat mode
        if (pageMode !== 'chat') return;

        // Silent poll guard: never clobber open dropdowns/inline rename inside stream,
        // while allowing smooth in-place stream updates even when user's cursor is in #acComposer!
        if (silent && hasSilentStreamRenderBlocker()) {
          return;
        }

        const curStream = hostEl.querySelector('#acStream');
        const wasNearBottom = curStream
          ? curStream.scrollHeight - curStream.scrollTop - curStream.clientHeight <= 80
          : true;
        const shouldScrollBottom = scrollBottom
          ? true
          : silent
            ? wasNearBottom && messages.length > prevCount
            : messages.length > prevCount;

        if (curStream && lastRenderedRoomId === activeRoomId) {
          updateChatStageInPlace({
            scrollBottom: shouldScrollBottom,
            stickIfNearBottom: silent && wasNearBottom,
          });
        } else {
          render({ preserveFocus: silent, scrollBottom: shouldScrollBottom, stickIfNearBottom: silent && wasNearBottom });
        }
      } catch (err) {
        if (!silent) toast(err?.message || '拉取消息失败', 'danger');
      } finally {
        fetchingRoomMsgs = false;
        if (!destroyed && refetchRoomMsgsQueued) {
          const nextOpts = refetchRoomMsgsQueued;
          refetchRoomMsgsQueued = null;
          await fetchRoomMessages(nextOpts);
        }
      }
    })();

    roomMsgsInflightPromise = runPromise;
    try {
      await runPromise;
    } finally {
      if (roomMsgsInflightPromise === runPromise) {
        roomMsgsInflightPromise = null;
      }
    }
  }

  function normalizeServerSkill(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id || '').trim();
    const name = String(raw.name || raw.title || '').trim();
    if (!id && !name) return null;
    const rawCmd = String(raw.command || '').trim();
    const command = rawCmd ? (rawCmd.startsWith('/') ? rawCmd : `/${rawCmd}`).replace(/\s+/g, '') : '';
    const roleIds = Array.isArray(raw.roleIds)
      ? raw.roleIds.map((x) => String(x || '').trim()).filter(Boolean)
      : Array.isArray(raw.role_ids)
        ? raw.role_ids.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
    return {
      id: id || `sk-${Date.now()}`,
      name: name || command.replace(/^\//, '') || '未命名 Skill',
      command,
      category: String(raw.category || 'general').trim() || 'general',
      description: String(raw.description || '').trim(),
      instruction: String(raw.instruction || raw.prompt || '').trim(),
      roleIds,
      enabled: raw.enabled !== false,
      updatedAt: raw.updatedAt || raw.updated_at || '',
    };
  }

  async function fetchSkills({ silent = false } = {}) {
    try {
      const res = await apiGet('/api/agent-chat/skills');
      if (destroyed) return;
      const list = Array.isArray(res?.skills) ? res.skills.map(normalizeServerSkill).filter(Boolean) : [];
      skillsList = list;
      skillsLoaded = true;
      syncRolesSkillsFromSkillsList();
      if (selectedSkillId && !skillsList.some((x) => x.id === selectedSkillId)) {
        selectedSkillId = skillsList[0]?.id || '';
      } else if (!selectedSkillId && skillsList.length) {
        selectedSkillId = skillsList[0].id;
      }
      if (!silent) render({ preserveFocus: true });
      else if (
        (pageMode === 'settings' && (settingsTab === 'skills' || settingsTab === 'roles')) ||
        (pageMode === 'chat' && messages.length === 0)
      ) {
        render({ preserveFocus: true });
      }
    } catch {
      skillsLoaded = true;
    }
  }

  function getCommandSkills() {
    const out = [];
    const seenCmd = new Set();
    for (const sk of skillsList) {
      if (sk.enabled === false || !sk.command) continue;
      const k = sk.command.toLowerCase();
      if (seenCmd.has(k)) continue;
      seenCmd.add(k);
      out.push({
        id: sk.id,
        command: sk.command,
        title: sk.name,
        prompt: sk.instruction || sk.description || '',
        description: sk.description || '',
        fromServer: true,
      });
    }
    for (const lk of customSkills) {
      if (!lk?.command) continue;
      const k = lk.command.toLowerCase();
      if (seenCmd.has(k)) continue;
      seenCmd.add(k);
      out.push({
        id: lk.id,
        command: lk.command,
        title: lk.title,
        prompt: lk.prompt || '',
        description: lk.prompt || '',
        fromServer: false,
      });
    }
    return out;
  }

  function syncRolesSkillsFromSkillsList() {
    if (!skillsLoaded || !Array.isArray(roles)) return;
    const activeSkills = skillsList.filter((sk) => sk && sk.enabled !== false);
    roles = roles.map((r) => {
      if (!r || !r.id) return r;
      const bound = activeSkills
        .filter((sk) => Array.isArray(sk.roleIds) && (sk.roleIds.includes('*') || sk.roleIds.includes(r.id)))
        .map((sk) => ({
          id: sk.id,
          name: sk.name,
          command: sk.command,
          category: sk.category,
          description: sk.description,
          instruction: sk.instruction,
          enabled: true,
        }));
      return { ...r, skills: bound };
    });
  }

  function getRoleBoundSkills(roleId, { includeDisabled = false } = {}) {
    if (!roleId) return [];
    const out = [];
    const seen = new Set();
    if (skillsLoaded) {
      for (const sk of skillsList) {
        if (!includeDisabled && sk.enabled === false) continue;
        if (Array.isArray(sk.roleIds) && (sk.roleIds.includes('*') || sk.roleIds.includes(roleId))) {
          seen.add(sk.id);
          out.push(sk);
        }
      }
      return out;
    }
    const roleObj = roles.find((r) => r.id === roleId);
    if (Array.isArray(roleObj?.skills)) {
      for (const rs of roleObj.skills) {
        const norm = normalizeServerSkill(rs);
        if (norm && (includeDisabled || norm.enabled !== false) && !seen.has(norm.id)) {
          seen.add(norm.id);
          out.push(norm);
        }
      }
    }
    return out;
  }

  function getOrderedSkillCategories(list = skillsList) {
    const counts = new Map();
    for (const sk of list) {
      const cat = String(sk.category || 'general').trim() || 'general';
      counts.set(cat, (counts.get(cat) || 0) + 1);
    }
    const presetOrder = SKILL_CATEGORY_PRESETS.map((c) => c.id);
    const orderedKeys = [];
    for (const pid of presetOrder) {
      if (counts.has(pid)) orderedKeys.push(pid);
    }
    for (const k of counts.keys()) {
      if (!orderedKeys.includes(k)) orderedKeys.push(k);
    }
    return orderedKeys.map((id) => ({
      ...getSkillCategoryMeta(id),
      id,
      count: counts.get(id) || 0,
    }));
  }

  async function handleDeleteSkill(skillId) {
    if (!skillId) return false;
    try {
      const res = await apiDelete(`/api/agent-chat/skills/${encodeURIComponent(skillId)}`);
      if (destroyed) return false;
      if (Array.isArray(res?.skills)) {
        skillsList = res.skills.map(normalizeServerSkill).filter(Boolean);
      } else {
        skillsList = skillsList.filter((x) => x.id !== skillId);
      }
      skillsLoaded = true;
      syncRolesSkillsFromSkillsList();
      if (selectedSkillId === skillId) {
        selectedSkillId = skillsList[0]?.id || '';
      }
      if (skillConfirmDeleteId === skillId) {
        skillConfirmDeleteId = '';
      }
      toast('已删除 Skill 并同步移出关联角色', 'info');
      render({ preserveFocus: false });
      return true;
    } catch (err) {
      if (!destroyed) toast(err?.message || '删除 Skill 失败', 'danger');
      return false;
    }
  }

  function openSkillEditorDrawer({ skill = null, isNew = false, showImport = false, focusRoles = false } = {}) {
    const editingSkill = !isNew && skill ? skill : null;
    const defaultCat = editingSkill
      ? editingSkill.category || 'general'
      : skillsCategoryFilter !== 'all'
        ? skillsCategoryFilter
        : 'general';

    const state = {
      id: editingSkill?.id || '',
      isNew: !editingSkill,
      name: editingSkill?.name || '',
      command: editingSkill?.command || '',
      category: defaultCat,
      description: editingSkill?.description || '',
      instruction: editingSkill?.instruction || '',
      roleIds: editingSkill
        ? Array.isArray(editingSkill.roleIds)
          ? [...editingSkill.roleIds]
          : []
        : ['*'],
      enabled: editingSkill ? editingSkill.enabled !== false : true,
      importOpen: Boolean(showImport),
      importText: '',
      importFileName: '',
      saving: false,
      importing: false,
      confirmDelete: false,
    };

    const existingCustomCats = Array.from(
      new Set(
        skillsList
          .map((s) => String(s.category || '').trim())
          .filter((c) => c && !SKILL_CATEGORY_PRESETS.some((p) => p.id === c.toLowerCase()))
      )
    );

    const buildDrawerHtml = () => {
      const roleSet = new Set(Array.isArray(state.roleIds) ? state.roleIds : []);
      const isAll = roleSet.has('*');
      const curCat = String(state.category || 'general').trim() || 'general';
      const curCatMeta = getSkillCategoryMeta(curCat);
      const catQuickChoices = [
        ...SKILL_CATEGORY_PRESETS,
        ...existingCustomCats.map((c) => getSkillCategoryMeta(c)),
      ];

      return `
        <div class="ac-sk-drawer-wrap">
          <div class="ac-sk-drawer-import-box ${state.importOpen ? 'is-open' : ''}">
            <div class="ac-sk-drawer-import-head">
              <span class="ac-title-with-ico" style="font-size:12px;font-weight:680;color:var(--text-primary);">${AC_ICONS.fileText}<span>从 SKILL.md 导入</span></span>
              <button type="button" class="ac-btn subtle sm" id="acSkDrwToggleImport">${state.importOpen ? '收起' : '展开导入'}</button>
            </div>
            ${
              state.importOpen
                ? `
              <div class="ac-sk-drawer-import-body">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <button type="button" class="ac-btn subtle sm" id="acSkDrwPickFile">选择本地 .md 文件</button>
                  <input type="file" id="acSkDrwFileInput" accept=".md,.markdown,.txt" hidden />
                  <span class="mono" style="font-size:11px;color:var(--text-muted);">${esc(state.importFileName || '支持 YAML Frontmatter + Markdown 正文')}</span>
                </div>
                <textarea
                  class="ac-input mono ac-sk-drw-import-ta"
                  id="acSkDrwImportText"
                  rows="5"
                  placeholder="---&#10;name: 故障复盘助手&#10;command: /复盘&#10;category: ops&#10;description: 生成结构化根因复盘报告&#10;---&#10;# 指令规范&#10;1. 先列时间线与影响范围..."
                >${esc(state.importText)}</textarea>
                <div style="display:flex;justify-content:flex-end;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="ac-btn subtle sm" id="acSkDrwParseFill">解析填充到下方表单</button>
                  ${
                    state.isNew
                      ? `<button type="button" class="ac-btn primary sm" id="acSkDrwDirectImport" ${state.importing ? 'disabled' : ''}>${state.importing ? '导入中…' : '直接解析并保存'}</button>`
                      : ''
                  }
                </div>
              </div>
            `
                : ''
            }
          </div>

          <form id="acSkDrawerForm" class="ac-sk-drawer-form" autocomplete="off">
            <div class="ac-re-row-2">
              <div>
                <label class="ac-field-label" for="acSkDrwName">Skill 名称 *</label>
                <input class="ac-input" id="acSkDrwName" maxlength="64" required value="${esc(state.name)}" placeholder="例如：故障根因复盘 / 周报生成" />
              </div>
              <div>
                <label class="ac-field-label" for="acSkDrwCommand">/快捷指令（可选）</label>
                <input class="ac-input mono" id="acSkDrwCommand" maxlength="32" value="${esc(state.command)}" placeholder="留空=自动调用，如 /周报" />
              </div>
            </div>

            <div class="ac-sk-drawer-cat-sec">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                <label class="ac-field-label" for="acSkDrwCategory" style="margin:0;">所属分类（可点选预设或输入自定义分类）</label>
                <span class="ac-sk-cat-tag is-${esc(curCatMeta.tone)} is-xs">${esc(curCatMeta.label)}</span>
              </div>
              <div class="ac-sk-cat-presets">
                ${catQuickChoices
                  .map((c) => {
                    const active = curCat.toLowerCase() === c.id.toLowerCase() || curCat === c.label;
                    return `<button type="button" class="ac-sk-cat-pill is-${esc(c.tone)} ${active ? 'active' : ''}" data-sk-drw-cat="${esc(c.id)}">${esc(c.label)}</button>`;
                  })
                  .join('')}
              </div>
              <input class="ac-input" id="acSkDrwCategory" maxlength="32" value="${esc(state.category)}" placeholder="输入预设键或任意自定义分类，如 general / nas / 财务" />
            </div>

            <div>
              <label class="ac-field-label" for="acSkDrwDesc">简短说明</label>
              <input class="ac-input" id="acSkDrwDesc" maxlength="200" value="${esc(state.description)}" placeholder="一句话描述适用场景与触发条件" />
            </div>

            <div>
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">
                <label class="ac-field-label" for="acSkDrwInstruction" style="margin:0;">Skill 指令正文</label>
                <button type="button" class="ac-btn subtle sm" id="acSkDrwLoadMdBody" style="height:22px;padding:0 8px;font-size:11px;">从 .md 导入正文</button>
                <input type="file" id="acSkDrwBodyFileInput" accept=".md,.markdown,.txt" hidden />
              </div>
              <textarea class="ac-input ac-sk-textarea" id="acSkDrwInstruction" rows="6" maxlength="12000" placeholder="编写角色执行该 Skill 时需严格遵循的步骤、约束与输出结构…">${esc(state.instruction)}</textarea>
            </div>

            <div class="ac-sk-roles-sec" id="acSkDrwRolesSec">
              <div class="ac-field-label">适用角色（勾选即装配）</div>
              <div class="ac-sk-roles-grid">
                <button type="button" class="ac-sk-role-chip ${isAll ? 'active' : ''}" data-sk-drw-role="*">✦ 全部角色</button>
                ${roles
                  .map((r) => {
                    const active = isAll || roleSet.has(r.id);
                    return `
                      <button type="button" class="ac-sk-role-chip ${active ? 'active' : ''}" data-sk-drw-role="${esc(r.id)}">
                        ${renderRoleAvatar(r, 'xs')}
                        <span>${esc(r.name)}</span>
                        ${active ? '<span class="ac-sk-role-chk">✓</span>' : ''}
                      </button>
                    `;
                  })
                  .join('')}
              </div>
            </div>

            <label class="ac-rd-switch-row is-compact">
              <input type="checkbox" id="acSkDrwEnabled" ${state.enabled ? 'checked' : ''} />
              <span>启用该 Skill（停用后不会在对话或快捷菜单中触发）</span>
            </label>

            <div class="ac-sk-drawer-foot">
              <div>
                ${
                  !state.isNew && state.id
                    ? state.confirmDelete
                      ? `<span class="ac-gw-del-confirm"><button type="button" class="ac-btn danger sm" id="acSkDrwDelConfirm">确认删除</button><button type="button" class="ac-btn subtle sm" id="acSkDrwDelCancel">取消</button></span>`
                      : `<button type="button" class="ac-btn danger-subtle sm" id="acSkDrwDelAsk">删除 Skill</button>`
                    : ''
                }
              </div>
              <div style="display:flex;align-items:center;gap:8px;">
                <button type="button" class="ac-btn subtle sm" id="acSkDrwCancel">取消</button>
                <button type="submit" class="ac-btn primary sm" id="acSkDrwSave" ${state.saving ? 'disabled' : ''}>
                  ${state.saving ? '保存中…' : state.isNew ? '创建 Skill' : '保存修改'}
                </button>
              </div>
            </div>
          </form>
        </div>
      `;
    };

    openDrawer({
      title: editingSkill ? `编辑 Skill · ${editingSkill.name}` : showImport ? '导入 SKILL.md' : '新建 Skill',
      subtitle: editingSkill ? '修改分类、指令正文或装配角色，保存后即时生效' : '可按分类沉淀团队通用规范与 /快捷指令',
      width: 560,
      contentHtml: `<div id="acSkillDrawerHost">${buildDrawerHtml()}</div>`,
      onMount(drawerBodyEl, { close }) {
        const syncInputs = () => {
          const n = drawerBodyEl.querySelector('#acSkDrwName');
          const c = drawerBodyEl.querySelector('#acSkDrwCommand');
          const cat = drawerBodyEl.querySelector('#acSkDrwCategory');
          const d = drawerBodyEl.querySelector('#acSkDrwDesc');
          const inst = drawerBodyEl.querySelector('#acSkDrwInstruction');
          const en = drawerBodyEl.querySelector('#acSkDrwEnabled');
          const imp = drawerBodyEl.querySelector('#acSkDrwImportText');
          if (n) state.name = n.value;
          if (c) state.command = c.value;
          if (cat) state.category = cat.value;
          if (d) state.description = d.value;
          if (inst) state.instruction = inst.value;
          if (en) state.enabled = Boolean(en.checked);
          if (imp) state.importText = imp.value;
        };

        const bindDrawer = () => {
          const box = drawerBodyEl.querySelector('#acSkillDrawerHost');
          if (!box) return;
          const redraw = () => {
            box.innerHTML = buildDrawerHtml();
            bindDrawer();
          };

          box.querySelector('#acSkDrwToggleImport')?.addEventListener('click', () => {
            syncInputs();
            state.importOpen = !state.importOpen;
            redraw();
          });

          const fileInp = box.querySelector('#acSkDrwFileInput');
          box.querySelector('#acSkDrwPickFile')?.addEventListener('click', () => fileInp?.click());
          fileInp?.addEventListener('change', (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const reader = new FileReader();
            reader.onload = () => {
              syncInputs();
              state.importText = String(reader.result || '');
              state.importFileName = f.name;
              redraw();
            };
            reader.readAsText(f);
          });

          box.querySelector('#acSkDrwParseFill')?.addEventListener('click', () => {
            syncInputs();
            const raw = String(state.importText || '').trim();
            if (!raw) {
              toast('请先选择本地 .md 文件或粘贴 SKILL.md 内容', 'warn');
              return;
            }
            const parsed = parseSkillMdFrontmatter(raw);
            if (parsed.name) state.name = parsed.name;
            if (parsed.command) state.command = parsed.command;
            if (parsed.category) state.category = parsed.category;
            if (parsed.description) state.description = parsed.description;
            if (parsed.instruction) state.instruction = parsed.instruction;
            state.importOpen = false;
            toast('已解析 SKILL.md 并填充表单，确认后点击保存', 'ok');
            redraw();
          });

          box.querySelector('#acSkDrwDirectImport')?.addEventListener('click', async () => {
            syncInputs();
            const markdown = String(state.importText || '').trim();
            if (!markdown) {
              toast('请先粘贴或选择 SKILL.md 内容', 'warn');
              return;
            }
            state.importing = true;
            redraw();
            try {
              const res = await apiPost('/api/agent-chat/skills', {
                markdown,
                roleIds: Array.isArray(state.roleIds) ? state.roleIds : ['*'],
                enabled: Boolean(state.enabled),
              });
              const created = normalizeServerSkill(res?.skill);
              close();
              if (created) selectedSkillId = created.id;
              toast(`已导入 Skill「${created?.name || '新技能'}」`, 'ok');
              await fetchSkills({ silent: false });
              await fetchBootstrap({ silent: true });
            } catch (err) {
              state.importing = false;
              redraw();
              toast(err?.message || '导入 SKILL.md 失败', 'danger');
            }
          });

          const bodyFileInp = box.querySelector('#acSkDrwBodyFileInput');
          box.querySelector('#acSkDrwLoadMdBody')?.addEventListener('click', () => bodyFileInp?.click());
          bodyFileInp?.addEventListener('change', (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const reader = new FileReader();
            reader.onload = () => {
              syncInputs();
              const parsed = parseSkillMdFrontmatter(String(reader.result || ''));
              if (!state.name && parsed.name) state.name = parsed.name;
              if (!state.command && parsed.command) state.command = parsed.command;
              if (parsed.category && state.category === 'general') state.category = parsed.category;
              if (!state.description && parsed.description) state.description = parsed.description;
              state.instruction = parsed.instruction || String(reader.result || '');
              toast(`已读取「${f.name}」内容`, 'ok');
              redraw();
            };
            reader.readAsText(f);
          });

          box.querySelectorAll('[data-sk-drw-cat]').forEach((btn) => {
            btn.addEventListener('click', () => {
              syncInputs();
              state.category = btn.getAttribute('data-sk-drw-cat') || 'general';
              redraw();
            });
          });

          box.querySelectorAll('[data-sk-drw-role]').forEach((btn) => {
            btn.addEventListener('click', () => {
              syncInputs();
              const rid = btn.getAttribute('data-sk-drw-role') || '';
              const cur = new Set(Array.isArray(state.roleIds) ? state.roleIds : []);
              if (rid === '*') {
                state.roleIds = cur.has('*') ? [] : ['*'];
              } else if (cur.has('*')) {
                const expanded = new Set(roles.map((r) => r.id));
                expanded.delete(rid);
                state.roleIds = Array.from(expanded);
              } else if (cur.has(rid)) {
                cur.delete(rid);
                state.roleIds = Array.from(cur);
              } else {
                cur.add(rid);
                state.roleIds = Array.from(cur);
              }
              redraw();
            });
          });

          box.querySelector('#acSkDrwCancel')?.addEventListener('click', () => close());

          box.querySelector('#acSkDrwDelAsk')?.addEventListener('click', () => {
            syncInputs();
            state.confirmDelete = true;
            redraw();
          });
          box.querySelector('#acSkDrwDelCancel')?.addEventListener('click', () => {
            syncInputs();
            state.confirmDelete = false;
            redraw();
          });
          box.querySelector('#acSkDrwDelConfirm')?.addEventListener('click', async () => {
            const ok = await handleDeleteSkill(state.id);
            if (ok) close();
          });

          box.querySelector('#acSkDrawerForm')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (state.saving) return;
            syncInputs();
            const cleanName = String(state.name || '').trim();
            if (!cleanName) {
              toast('请填写 Skill 名称', 'warn');
              return;
            }
            const rawCmd = String(state.command || '').trim();
            const command = rawCmd ? (rawCmd.startsWith('/') ? rawCmd : `/${rawCmd}`).replace(/\s+/g, '') : '';
            const payload = {
              name: cleanName,
              command,
              category: String(state.category || 'general').trim() || 'general',
              description: String(state.description || '').trim(),
              instruction: String(state.instruction || '').trim(),
              roleIds: Array.isArray(state.roleIds) ? state.roleIds : [],
              enabled: Boolean(state.enabled),
            };
            state.saving = true;
            redraw();
            try {
              let res;
              if (state.isNew || !state.id) {
                res = await apiPost('/api/agent-chat/skills', payload);
                toast(`已创建 Skill「${cleanName}」`, 'ok');
              } else {
                res = await apiPut(`/api/agent-chat/skills/${encodeURIComponent(state.id)}`, payload);
                toast(`已保存 Skill「${cleanName}」`, 'ok');
              }
              if (destroyed) return;
              const saved = normalizeServerSkill(res?.skill || { ...payload, id: state.id });
              if (saved) selectedSkillId = saved.id;
              close();
              await fetchSkills({ silent: true });
              await fetchBootstrap({ silent: true });
              render({ preserveFocus: false });
            } catch (err) {
              state.saving = false;
              redraw();
              toast(err?.message || '保存 Skill 失败', 'danger');
            }
          });
        };

        bindDrawer();
        if (focusRoles) {
          drawerBodyEl.querySelector('#acSkDrwRolesSec')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else if (showImport) {
          drawerBodyEl.querySelector('#acSkDrwImportText')?.focus();
        } else if (isNew) {
          drawerBodyEl.querySelector('#acSkDrwName')?.focus();
        }
      },
    });
  }

  async function handleToggleRoleSkillBinding(roleId, skillId, shouldBind) {
    if (!roleId || !skillId) return false;
    const sk = skillsList.find((x) => x.id === skillId);
    if (!sk) return false;
    let nextRoleIds = Array.isArray(sk.roleIds) ? [...sk.roleIds] : [];
    if (nextRoleIds.includes('*')) {
      if (!shouldBind) {
        nextRoleIds = roles.map((r) => r.id).filter((id) => id !== roleId);
      }
    } else if (shouldBind) {
      if (!nextRoleIds.includes(roleId)) nextRoleIds.push(roleId);
    } else {
      nextRoleIds = nextRoleIds.filter((id) => id !== roleId);
    }
    try {
      const res = await apiPut(`/api/agent-chat/skills/${encodeURIComponent(skillId)}`, {
        ...sk,
        roleIds: nextRoleIds,
      });
      if (destroyed) return false;
      if (Array.isArray(res?.skills)) {
        skillsList = res.skills.map(normalizeServerSkill).filter(Boolean);
      } else {
        const updated = normalizeServerSkill(res?.skill || { ...sk, roleIds: nextRoleIds });
        if (updated) {
          skillsList = skillsList.map((x) => (x.id === skillId ? updated : x));
        }
      }
      skillsLoaded = true;
      syncRolesSkillsFromSkillsList();
      toast(shouldBind ? `已装配 Skill「${sk.name}」` : `已卸下 Skill「${sk.name}」`, 'ok');
      render({ preserveFocus: true });
      return true;
    } catch (err) {
      if (!destroyed) toast(err?.message || '更新角色 Skill 失败', 'danger');
      return false;
    }
  }

  function openRoleSkillPoolModal(roleObj) {
    if (!roleObj?.id) return;
    let poolSearch = '';
    let poolCat = 'all';
    let busySkillId = '';

    const isBound = (sk) =>
      Array.isArray(sk.roleIds) && (sk.roleIds.includes('*') || sk.roleIds.includes(roleObj.id));

    const buildBody = () => {
      const cats = getOrderedSkillCategories(skillsList);
      const q = poolSearch.trim().toLowerCase();
      const filtered = skillsList.filter((sk) => {
        if (poolCat !== 'all' && String(sk.category || 'general').trim() !== poolCat) return false;
        if (!q) return true;
        const catMeta = getSkillCategoryMeta(sk.category);
        return (
          String(sk.name || '').toLowerCase().includes(q) ||
          String(sk.command || '').toLowerCase().includes(q) ||
          String(sk.description || '').toLowerCase().includes(q) ||
          String(sk.category || '').toLowerCase().includes(q) ||
          String(catMeta.label || '').toLowerCase().includes(q)
        );
      });
      const boundTotal = skillsList.filter(isBound).length;

      return `
        <div class="ac-sk-pool-modal">
          <div class="ac-sk-pool-modal-top">
            <input
              type="text"
              class="ac-input"
              id="acRolePoolSearch"
              value="${esc(poolSearch)}"
              placeholder="搜索 Skill 名称、/指令或分类…"
              autocomplete="off"
              style="flex:1;height:32px;font-size:12.5px;"
            />
            <span class="ac-pill blue">已装配 ${boundTotal} / ${skillsList.length}</span>
          </div>

          <div class="ac-sk-cat-bar" role="tablist" aria-label="Skill 分类筛选">
            <button type="button" class="ac-sk-cat-pill ${poolCat === 'all' ? 'active' : ''}" data-pool-cat="all">
              全部 <span class="mono">${skillsList.length}</span>
            </button>
            ${cats
              .map(
                (c) => `
              <button type="button" class="ac-sk-cat-pill is-${esc(c.tone)} ${poolCat === c.id ? 'active' : ''}" data-pool-cat="${esc(c.id)}">
                ${esc(c.label)} <span class="mono">${c.count}</span>
              </button>
            `
              )
              .join('')}
          </div>

          <div class="ac-skill-pool-modal-grid">
            ${
              filtered.length
                ? filtered
                    .map((sk) => {
                      const bound = isBound(sk);
                      const catMeta = getSkillCategoryMeta(sk.category);
                      const isBusy = busySkillId === sk.id;
                      const preview = sk.description || sk.instruction || '暂无说明';
                      return `
                        <button
                          type="button"
                          class="ac-skill-pool-card ${bound ? 'is-bound' : ''} ${sk.enabled === false ? 'is-disabled' : ''}"
                          data-pool-toggle-skill="${esc(sk.id)}"
                          data-bound="${bound ? '1' : '0'}"
                          ${isBusy ? 'disabled' : ''}
                        >
                          <div class="ac-skill-pool-card-head">
                            <span class="ac-sk-cat-tag is-${esc(catMeta.tone)} is-xs">${esc(catMeta.label)}</span>
                            ${sk.command ? `<span class="ac-skill-cmd-pill mono">${esc(sk.command)}</span>` : ''}
                            <span class="ac-skill-pool-check ${bound ? 'on' : ''}">${isBusy ? '…' : bound ? '✓ 已装配' : '+ 装配'}</span>
                          </div>
                          <div class="ac-skill-pool-card-title">
                            <span>${esc(sk.name)}</span>
                            ${sk.enabled === false ? '<span class="ac-pill warn" style="font-size:10px;">已停用</span>' : ''}
                          </div>
                          <div class="ac-skill-pool-card-desc">${esc(preview)}</div>
                        </button>
                      `;
                    })
                    .join('')
                : `<div class="ac-roles-list-empty" style="grid-column:1/-1;padding:28px 12px;">${skillsList.length ? '当前筛选下暂无 Skill' : 'Skill 池为空，可前往 Skill 管理中心新建或导入'}</div>`
            }
          </div>

          <div class="ac-sk-pool-modal-foot">
            <button type="button" class="ac-btn subtle sm" id="acRolePoolGotoCenter">去 Skill 管理中心新建 / 导入 ↗</button>
            <button type="button" class="ac-btn primary sm" id="acRolePoolDone">完成</button>
          </div>
        </div>
      `;
    };

    openModal({
      title: `从 Skill 池装配技能 · ${roleObj.name}`,
      width: 760,
      contentHtml: `<div id="acRoleSkillPoolHost">${buildBody()}</div>`,
      onMount(modalEl, { close }) {
        const bind = () => {
          const box = modalEl.querySelector('#acRoleSkillPoolHost');
          if (!box) return;
          const redraw = () => {
            box.innerHTML = buildBody();
            bind();
          };

          box.querySelector('#acRolePoolSearch')?.addEventListener('input', (e) => {
            poolSearch = e.target.value;
            redraw();
            const inp = box.querySelector('#acRolePoolSearch');
            if (inp) {
              inp.focus();
              inp.setSelectionRange(poolSearch.length, poolSearch.length);
            }
          });

          box.querySelectorAll('[data-pool-cat]').forEach((btn) => {
            btn.addEventListener('click', () => {
              poolCat = btn.getAttribute('data-pool-cat') || 'all';
              redraw();
            });
          });

          box.querySelectorAll('[data-pool-toggle-skill]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const sid = btn.getAttribute('data-pool-toggle-skill') || '';
              if (!sid || busySkillId) return;
              const currentlyBound = btn.getAttribute('data-bound') === '1';
              busySkillId = sid;
              redraw();
              await handleToggleRoleSkillBinding(roleObj.id, sid, !currentlyBound);
              busySkillId = '';
              redraw();
            });
          });

          box.querySelector('#acRolePoolGotoCenter')?.addEventListener('click', () => {
            close();
            settingsTab = 'skills';
            if (!skillsLoaded) fetchSkills();
            render({ preserveFocus: false });
          });

          box.querySelector('#acRolePoolDone')?.addEventListener('click', () => close());
        };
        bind();
      },
    });
  }

  async function fetchRoomArtifacts(roomId) {
    if (!roomId) return;
    try {
      const res = await apiGet(`/api/agent-chat/artifacts?roomId=${encodeURIComponent(roomId)}&includeDisbanded=1`);
      if (destroyed || roomId !== activeRoomId) return;
      roomArtifacts = Array.isArray(res?.items)
        ? res.items
        : Array.isArray(res?.artifacts)
          ? res.artifacts
          : [];
      if (pageMode === 'chat' && rightTab === 'artifacts') {
        updateRightInspectorInPlace({ animate: false });
      }
    } catch {
      // keep existing roomArtifacts
    }
  }

  async function handleAddTodo(rawTitle) {
    const title = String(rawTitle || '').trim();
    if (!title || !activeRoomId || todoSubmitting) return;
    todoSubmitting = true;
    try {
      const res = await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(activeRoomId)}/todos`, {
        title,
        status: 'todo',
      });
      if (destroyed) return;
      if (Array.isArray(res?.todos)) {
        roomTodos = res.todos;
      } else if (res?.todo) {
        roomTodos = [...roomTodos, res.todo];
      }
      todoQuickDraft = '';
      render({ preserveFocus: false });
      hostEl.querySelector('#acTodoQuickInput')?.focus();
    } catch (err) {
      if (!destroyed) toast(err?.message || '添加任务失败', 'danger');
    } finally {
      todoSubmitting = false;
    }
  }

  async function handleToggleTodo(todoId, nextStatus) {
    if (!todoId || !activeRoomId) return;
    const prevTodos = [...roomTodos];
    roomTodos = roomTodos.map((t) => (t.id === todoId ? { ...t, status: nextStatus } : t));
    render({ preserveFocus: true });
    try {
      const res = await apiPatch(
        `/api/agent-chat/rooms/${encodeURIComponent(activeRoomId)}/todos/${encodeURIComponent(todoId)}`,
        { status: nextStatus }
      );
      if (destroyed) return;
      if (Array.isArray(res?.todos)) roomTodos = res.todos;
      else if (res?.todo) roomTodos = roomTodos.map((t) => (t.id === todoId ? res.todo : t));
      render({ preserveFocus: true });
    } catch (err) {
      roomTodos = prevTodos;
      if (!destroyed) {
        toast(err?.message || '更新任务状态失败', 'danger');
        render({ preserveFocus: true });
      }
    }
  }

  async function handleDeleteTodo(todoId) {
    if (!todoId || !activeRoomId) return;
    const prevTodos = [...roomTodos];
    roomTodos = roomTodos.filter((t) => t.id !== todoId);
    render({ preserveFocus: true });
    try {
      await apiDelete(
        `/api/agent-chat/rooms/${encodeURIComponent(activeRoomId)}/todos/${encodeURIComponent(todoId)}`
      );
    } catch (err) {
      roomTodos = prevTodos;
      if (!destroyed) {
        toast(err?.message || '删除任务失败', 'danger');
        render({ preserveFocus: true });
      }
    }
  }

  function readFileAsBase64Local(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(new Error('读取文件失败'));
      reader.readAsDataURL(file);
    });
  }

  function fmtBytesMini(bytes) {
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function insertAttachmentChipInComposer(art) {
    if (!art || !art.id) return;
    const isImg = art.category === 'image' || String(art.mimeType || '').startsWith('image/');
    const rawName = String(art.title || art.filename || art.label || (isImg ? '图片' : '文件')).replace(/^(?:🖼️|📄|📎)\s*/, '');
    if (isImg) {
      const previewUrl =
        art.localPreviewUrl ||
        art.previewUrl ||
        `/api/agent-chat/artifacts/${encodeURIComponent(art.id)}/content`;
      if (!composerAttachments.some((x) => x.id === art.id)) {
        composerAttachments = [
          ...composerAttachments,
          {
            id: art.id,
            title: rawName,
            mimeType: art.mimeType || 'image/png',
            category: 'image',
            previewUrl,
            sizeBytes: art.sizeBytes || 0,
          },
        ];
      }
      syncComposerAttachTrayInPlace();
      return;
    }
    const chipIco = AC_ICONS.fileText;
    const chipHtml = `<span class="ac-inline-chip is-attachment is-file" contenteditable="false" data-chip-type="attachment" data-artifact-id="${esc(art.id)}" data-chip-value="${esc(rawName)}">${chipIco}<span class="ac-inline-chip-lbl">${esc(rawName)}</span><button type="button" class="ac-inline-chip-x" data-remove-inline-chip="1" aria-label="移除">✕</button></span>`;
    const comp = hostEl.querySelector('#acComposer');
    if (comp) {
      insertInlineChipAtCaret(comp, chipHtml, null);
    } else {
      composerHtml = `${composerHtml}${chipHtml}\u00A0`;
      composerText = `${composerText ? `${composerText} ` : ''}${rawName} `;
    }
  }

  async function handleChatFilesUpload(fileList) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length || !activeRoomId) return;
    chatUploading = true;
    const attachBtn = hostEl.querySelector('#acBtnAttach');
    if (attachBtn) {
      attachBtn.disabled = true;
      attachBtn.textContent = '上传中…';
    }
    let okCount = 0;
    try {
      for (const file of files) {
        try {
          const dataBase64 = await readFileAsBase64Local(file);
          const mimeType = file.type || 'application/octet-stream';
          const isImgFile = mimeType.startsWith('image/');
          const localPreviewUrl = isImgFile ? `data:${mimeType};base64,${dataBase64}` : '';
          const res = await apiPost('/api/agent-chat/artifacts/upload', {
            filename: file.name || `clipboard-${Date.now()}.png`,
            mimeType,
            dataBase64,
            roomId: activeRoomId,
          });
          if (destroyed) return;
          const art = res?.artifact;
          if (art && art.id) {
            insertAttachmentChipInComposer({ ...art, ...(localPreviewUrl ? { localPreviewUrl } : {}) });
            roomArtifacts = [art, ...roomArtifacts.filter((x) => x.id !== art.id)];
            okCount += 1;
          }
        } catch (err) {
          toast(err?.message || `上传 ${file.name || '文件'} 失败`, 'danger');
        }
      }
      if (okCount > 0) {
        toast(`已上传 ${okCount} 个文件并插入引用`, 'ok');
      }
    } finally {
      chatUploading = false;
      const nextBtn = hostEl.querySelector('#acBtnAttach');
      if (nextBtn) {
        nextBtn.disabled = false;
        nextBtn.innerHTML = `${AC_ICONS.paperclip}<span>附件</span>`;
      }
    }
  }

  function openChatLightbox(url, title = '图片预览') {
    openModal({
      title,
      width: 780,
      contentHtml: `
        <div class="ac-lightbox-wrap">
          <img class="ac-lightbox-img" src="${esc(url)}" alt="${esc(title)}" />
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
            <a class="ac-btn primary sm" href="${esc(url)}${url.includes('?') ? '&' : '?'}download=1" download style="text-decoration:none;">⬇ 下载原图</a>
            <button type="button" class="ac-btn subtle sm" id="acChatLightboxClose">关闭</button>
          </div>
        </div>
      `,
      onMount(body, { close }) {
        body.querySelector('#acChatLightboxClose')?.addEventListener('click', () => close());
      },
    });
  }

  function openDisbandCurrentRoomModal(roomObj) {
    if (!roomObj || !roomObj.id || isAssistantRoom(roomObj)) return;
    const roomId = roomObj.id;
    const roomName = roomObj.name || '未命名频道';
    openModal({
      title: `解散频道 #${roomName}`,
      width: 440,
      contentHtml: `
        <div class="ac-disband-confirm">
          <p class="ac-disband-warn">解散后仅删除本频道聊天记录；已生成的产物与上传文件仍完整保存在磁盘/外置存储和「产物管理」库中，绝不被删除。</p>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
            <button type="button" class="ac-btn subtle sm" id="acBtnCancelDisband">取消</button>
            <button type="button" class="ac-btn danger sm" id="acBtnConfirmDisband">确认解散</button>
          </div>
        </div>
      `,
      onMount(modalEl, { close }) {
        modalEl.querySelector('#acBtnCancelDisband')?.addEventListener('click', () => close());
        const okBtn = modalEl.querySelector('#acBtnConfirmDisband');
        okBtn?.addEventListener('click', async () => {
          okBtn.disabled = true;
          okBtn.textContent = '解散中…';
          try {
            await apiDelete(`/api/agent-chat/rooms/${encodeURIComponent(roomId)}`);
            if (destroyed) return;
            rooms = rooms.filter((r) => r.id !== roomId);
            broadcastChannelsSync('agent-chat');
            const fallbackId = rooms.find((r) => isAssistantRoom(r))?.id || ASSISTANT_ROOM_ID;
            activeRoomId = '';
            close();
            toast(`已解散频道 #${roomName}（历史产物已保留）`, 'info');
            await selectChannelInPlace(fallbackId, { focusComposer: false });
          } catch (err) {
            okBtn.disabled = false;
            okBtn.textContent = '确认解散';
            toast(err?.message || '解散频道失败', 'danger');
          }
        });
      },
    });
  }

  function findRoleByHandle(rawHandle) {
    const clean = String(rawHandle || '').replace(/^@/, '').trim().toLowerCase();
    if (!clean) return null;
    return (
      roles.find((r) => String(r.id || '').toLowerCase() === clean) ||
      roles.find((r) => String(r.name || '').toLowerCase() === clean) ||
      null
    );
  }

  function focusRichComposerEnd(el) {
    if (!el) return;
    el.focus();
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch {
      // ignore selection error
    }
  }

  function getTextBeforeCaret(el) {
    if (!el) return '';
    try {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return '';
      const range = sel.getRangeAt(0);
      if (!el.contains(range.startContainer)) return '';
      if (range.startContainer.nodeType === Node.TEXT_NODE) {
        return String(range.startContainer.textContent || '')
          .slice(0, range.startOffset)
          .replace(/\u00A0/g, ' ');
      }
      return '';
    } catch {
      return '';
    }
  }

  function insertPlainTextAtCaret(el, plainText) {
    if (!el) return;
    const text = String(plainText || '');
    el.focus();
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).startContainer)) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const node = document.createTextNode(text);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      } else {
        el.appendChild(document.createTextNode(text));
        focusRichComposerEnd(el);
      }
    } catch {
      el.appendChild(document.createTextNode(text));
    }
    syncRichComposerState(el);
  }

  function insertInlineChipAtCaret(el, chipHtml, replaceRegex = null) {
    if (!el) return;
    el.focus();
    try {
      const sel = window.getSelection();
      let range = null;
      if (sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).startContainer)) {
        range = sel.getRangeAt(0);
      } else {
        range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
      }

      if (replaceRegex && range.startContainer.nodeType === Node.TEXT_NODE) {
        const txtNode = range.startContainer;
        const fullStr = String(txtNode.textContent || '');
        const beforeRaw = fullStr.slice(0, range.startOffset);
        const beforeNorm = beforeRaw.replace(/\u00A0/g, ' ');
        const match = beforeNorm.match(replaceRegex);
        if (match) {
          const leadingSpace = match[1] || '';
          const matchStart = range.startOffset - match[0].length + leadingSpace.length;
          range.setStart(txtNode, Math.max(0, matchStart));
          range.deleteContents();
        }
      } else if (!range.collapsed) {
        range.deleteContents();
      }

      const tpl = document.createElement('template');
      tpl.innerHTML = chipHtml.trim();
      const chipNode = tpl.content.firstElementChild;
      if (!chipNode) return;
      const spaceNode = document.createTextNode('\u00A0');
      range.insertNode(spaceNode);
      range.insertNode(chipNode);
      range.setStartAfter(spaceNode);
      range.collapse(true);
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch {
      el.insertAdjacentHTML('beforeend', `${chipHtml}\u00A0`);
      focusRichComposerEnd(el);
    }
    syncRichComposerState(el);
  }

  function getMentionableRolesForCurrentRoom() {
    const curRoom = activeRoom();
    if (!curRoom || isDmRoom(curRoom) || isAssistantRoom(curRoom)) {
      return [];
    }
    const rawMembers = Array.isArray(curRoom.memberRoleIds)
      ? curRoom.memberRoleIds
      : Array.isArray(curRoom.members)
        ? curRoom.members
        : null;
    if (rawMembers === null) {
      return roles.filter((r) => r && r.enabled !== false);
    }
    const memberSet = new Set(rawMembers.filter(Boolean));
    return roles.filter((r) => r && r.enabled !== false && memberSet.has(r.id));
  }

  function serializeRichComposer(el) {
    const explicitRoleIds = [];
    const seenRoleIds = new Set();
    const matchedSkills = [];
    const seenSkillIds = new Set();
    const attachmentIds = [];
    const seenAttIds = new Set();
    const allCmdSkills = getCommandSkills();
    const mentionableIds = new Set(getMentionableRolesForCurrentRoom().map((r) => r.id));

    const addRoleId = (rid) => {
      if (rid && mentionableIds.has(rid) && !seenRoleIds.has(rid)) {
        seenRoleIds.add(rid);
        explicitRoleIds.push(rid);
      }
    };
    const addSkill = (sk) => {
      if (sk && !seenSkillIds.has(sk.id)) {
        seenSkillIds.add(sk.id);
        matchedSkills.push(sk);
      }
    };
    const addAttId = (aid) => {
      if (aid && !seenAttIds.has(aid)) {
        seenAttIds.add(aid);
        attachmentIds.push(aid);
      }
    };
    for (const att of composerAttachments) {
      if (att && att.id) addAttId(att.id);
    }

    const parts = [];
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === Node.TEXT_NODE) {
        parts.push(String(node.textContent || '').replace(/\u00A0/g, ' '));
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.classList.contains('ac-inline-chip')) {
        const chipType = node.getAttribute('data-chip-type') || '';
        const attId = node.getAttribute('data-artifact-id') || '';
        const chipVal = node.getAttribute('data-chip-value') || '';
        const mRoleId = node.getAttribute('data-mention-role') || '';
        const mRoleName = node.getAttribute('data-mention-name') || '';
        const sCmd = node.getAttribute('data-skill-cmd') || '';
        const sId = node.getAttribute('data-skill-id') || '';
        if (chipType === 'attachment' || attId) {
          if (attId) addAttId(attId);
          parts.push(chipVal || '📎 附件');
        } else if (mRoleId || mRoleName) {
          if (mRoleId) addRoleId(mRoleId);
          else {
            const found = findRoleByHandle(mRoleName);
            if (found) addRoleId(found.id);
          }
          parts.push(`@${mRoleName || mRoleId}`);
        } else if (sCmd || sId) {
          const sk =
            allCmdSkills.find((x) => x.id === sId) ||
            allCmdSkills.find((x) => x.command.toLowerCase() === sCmd.toLowerCase());
          if (sk) addSkill(sk);
          parts.push(sCmd || sk?.command || '');
        }
        return;
      }
      const tag = node.tagName;
      if (tag === 'BR') {
        parts.push('\n');
        return;
      }
      const isBlock = tag === 'DIV' || tag === 'P';
      if (isBlock && parts.length > 0 && !String(parts[parts.length - 1]).endsWith('\n')) {
        parts.push('\n');
      }
      for (const child of node.childNodes) {
        walk(child);
      }
    };

    if (el) {
      for (const child of el.childNodes) walk(child);
    } else if (composerText) {
      parts.push(composerText);
    }

    const text = parts
      .join('')
      .replace(/\r\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    for (const m of text.matchAll(/(?:^|[\s(（【\[「『“‘《〈,，。！？:：;；、])@([\u4e00-\u9fa5A-Za-z0-9_-]{1,20})/g)) {
      const found = findRoleByHandle(m[1]);
      if (found) addRoleId(found.id);
    }
    for (const m of text.matchAll(/(?:^|[\s(（「『“‘])(\/[\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{0,24})(?=$|[\s)）」』”’，。！？,;:：])/g)) {
      const sk = allCmdSkills.find((x) => x.command.toLowerCase() === m[1].toLowerCase());
      if (sk) addSkill(sk);
    }

    return { text, explicitRoleIds, matchedSkills, attachmentIds };
  }

  function syncRichComposerState(el) {
    if (!el) return;
    const hasChip = Boolean(el.querySelector('.ac-inline-chip'));
    const plain = String(el.textContent || '').replace(/\u00A0/g, ' ').trim();
    if (!hasChip && !plain) {
      if (el.innerHTML !== '') el.innerHTML = '';
      composerHtml = '';
      composerText = '';
      return;
    }
    composerHtml = el.innerHTML;
    composerText = serializeRichComposer(el).text;
  }

  function computeSlashCandidates(rawQuery = '') {
    const q = String(rawQuery || '').trim().toLowerCase().replace(/^\/+/, '');
    const curRoom = activeRoom();
    const builtinsExact = [];
    const builtinsFuzzy = [];
    for (const cmd of BUILTIN_SLASH_COMMANDS) {
      if (!isBuiltinCommandAllowedInRoom(cmd, curRoom)) continue;
      const cmdWord = cmd.command.slice(1).toLowerCase();
      if (!q) {
        builtinsExact.push({ ...cmd, itemType: 'builtin', fuzzyMatch: false, _score: 0 });
      } else if (
        cmdWord.startsWith(q) ||
        cmdWord.includes(q) ||
        cmd.title.toLowerCase().includes(q) ||
        cmd.description.toLowerCase().includes(q)
      ) {
        builtinsExact.push({
          ...cmd,
          itemType: 'builtin',
          fuzzyMatch: false,
          _score: cmdWord === q ? 0 : cmdWord.startsWith(q) ? 1 : 2,
        });
      } else if (q.length >= 2) {
        const dist = editDistance(q, cmdWord);
        if (dist <= 2) {
          builtinsFuzzy.push({ ...cmd, itemType: 'builtin', fuzzyMatch: true, _score: 10 + dist });
        }
      }
    }
    builtinsExact.sort((a, b) => a._score - b._score);
    builtinsFuzzy.sort((a, b) => a._score - b._score);
    const matchedBuiltins = [...builtinsExact, ...builtinsFuzzy];

    const customExact = [];
    const customFuzzy = [];
    for (const sk of getCommandSkills()) {
      const skWord = String(sk.command || '').replace(/^\/+/, '').toLowerCase();
      if (!q) {
        customExact.push({ ...sk, itemType: 'skill', fuzzyMatch: false, _score: 0 });
      } else if (
        skWord.includes(q) ||
        String(sk.title || '').toLowerCase().includes(q) ||
        String(sk.description || '').toLowerCase().includes(q) ||
        String(sk.prompt || '').toLowerCase().includes(q)
      ) {
        customExact.push({
          ...sk,
          itemType: 'skill',
          fuzzyMatch: false,
          _score: skWord === q ? 0 : skWord.startsWith(q) ? 1 : 2,
        });
      } else if (q.length >= 2 && skWord) {
        const dist = editDistance(q, skWord);
        if (dist <= 2) {
          customFuzzy.push({ ...sk, itemType: 'skill', fuzzyMatch: true, _score: 10 + dist });
        }
      }
    }
    customExact.sort((a, b) => a._score - b._score);
    customFuzzy.sort((a, b) => a._score - b._score);
    return [...matchedBuiltins, ...customExact, ...customFuzzy];
  }

  function renderSkillPopoverInnerHtml() {
    const list = Array.isArray(skillCandidates) ? skillCandidates : [];
    const builtinRows = [];
    const skillRows = [];
    list.forEach((item, globalIdx) => {
      const isSel = globalIdx === skillMenuIdx;
      if (item.itemType === 'builtin') {
        builtinRows.push(`
          <button type="button" class="ac-mention-opt ac-slash-opt ${isSel ? 'selected' : ''}" data-pick-skill="${esc(item.id)}" data-slash-idx="${globalIdx}">
            <span class="ac-slash-badge cmd">指令</span>
            <div style="min-width:0;flex:1;">
              <div class="ac-slash-opt-top">
                <span class="mono ac-slash-cmd">${esc(item.command)}</span>
                ${item.argsHint ? `<span class="mono ac-slash-args">${esc(item.argsHint)}</span>` : ''}
                <span class="ac-slash-title">${esc(item.title)}</span>
                ${item.fuzzyMatch ? `<span class="ac-slash-fuzzy-pill">猜你想用</span>` : ''}
              </div>
              <div class="ac-slash-desc">${esc(item.description || '')}</div>
            </div>
          </button>
        `);
      } else {
        skillRows.push(`
          <button type="button" class="ac-mention-opt ac-slash-opt ${isSel ? 'selected' : ''}" data-pick-skill="${esc(item.id)}" data-slash-idx="${globalIdx}">
            <span class="ac-slash-badge skill">Skill</span>
            <div style="min-width:0;flex:1;">
              <div class="ac-slash-opt-top">
                <span class="mono ac-slash-cmd is-skill">${esc(item.command)}</span>
                <span class="ac-slash-title">${esc(item.title)}</span>
                ${item.fuzzyMatch ? `<span class="ac-slash-fuzzy-pill">猜你想用</span>` : ''}
              </div>
              <div class="ac-slash-desc">${esc(item.description || item.prompt || '')}</div>
            </div>
          </button>
        `);
      }
    });

    const bodyHtml =
      builtinRows.length || skillRows.length
        ? `
          ${
            builtinRows.length
              ? `<div class="ac-slash-group-head">内置指令</div>${builtinRows.join('')}`
              : ''
          }
          ${
            skillRows.length
              ? `<div class="ac-slash-group-head">自定义 Skill</div>${skillRows.join('')}`
              : ''
          }
        `
        : `<div class="ac-slash-empty">未匹配到内置指令或 Skill</div>`;

    return `
      <div class="ac-slash-scroll">${bodyHtml}</div>
      <div class="ac-skill-pop-foot">
        <button type="button" class="ac-btn subtle sm" data-open-skill-center="1" style="width:100%;">⚡ 管理 Skill 中心 ↗</button>
      </div>
    `;
  }

  function clearComposerInPlace() {
    const composerEl = hostEl.querySelector('#acComposer');
    composerText = '';
    composerHtml = '';
    composerAttachments = [];
    replyToMessages = [];
    mentionOpen = false;
    skillMenuOpen = false;
    if (composerEl) composerEl.innerHTML = '';
    hostEl.querySelector('#acMentionPop')?.classList.remove('open');
    hostEl.querySelector('#acSkillPop')?.classList.remove('open');
    syncComposerAttachTrayInPlace();
    syncComposerQuoteBarInPlace();
    syncComposerUiInPlace();
  }

  async function handleClearContextCommand(titleOrReason = '') {
    if (!activeRoomId) return;
    try {
      const cleanArg = String(titleOrReason || '').trim();
      const body = cleanArg ? { title: cleanArg, reason: cleanArg } : {};
      const res = await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(activeRoomId)}/clear`, body);
      if (destroyed) return;
      if (res?.contextStats) contextStats = res.contextStats;
      if (res?.dividerMsgId) expandedSegmentIds.delete(res.dividerMsgId);
      if (res?.divider?.id) expandedSegmentIds.delete(res.divider.id);
      visibleSegmentCountByRoom.set(activeRoomId, 1);
      toast('已清空上下文，上方旧对话已折叠归档', 'ok');
      await fetchRoomMessages({ silent: false, scrollBottom: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '清空上下文失败', 'danger');
    }
  }

  async function handleStopGenerationCommand() {
    if (!activeRoomId) return;
    try {
      const res = await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(activeRoomId)}/stop`, {});
      if (destroyed) return;
      const cnt = Number(res?.cancelledCount || 0);
      stopStreamRevealEngine({ clearSession: true });
      toast(cnt > 0 ? `已中止当前会话中 ${cnt} 个正在运行的任务` : '当前会话没有正在运行的生成任务', cnt > 0 ? 'ok' : 'info');
      await fetchRoomMessages({ silent: false, scrollBottom: false });
      schedulePoll();
    } catch (err) {
      if (!destroyed) toast(err?.message || '停止生成失败', 'danger');
    }
  }

  async function handleCreateNewSession({ name = '', archivePreviousRoomId = '' } = {}) {
    if (sessionActionBusy) return null;
    const curRoom = getEffectiveParentRoom(activeRoom()) || activeRoom();
    const inAsst = isAssistantRoom(curRoom) || curRoom?.id === ASSISTANT_ROOM_ID;
    const inDm = isDmRoom(curRoom);
    if (!inAsst && !inDm) {
      await handleClearContextCommand(name || '新话题 · 上下文已重置');
      return null;
    }
    const kind = inAsst ? 'assistant' : 'dm';
    const roleId = inDm ? getDmRoleIdFromRoom(curRoom) : undefined;
    sessionActionBusy = true;
    try {
      const payload = {
        kind,
        ...(roleId ? { roleId } : {}),
        ...(String(name || '').trim() ? { name: String(name || '').trim() } : {}),
        ...(archivePreviousRoomId ? { archivePreviousRoomId } : {}),
      };
      const res = await apiPost('/api/agent-chat/sessions', payload);
      if (destroyed) return null;
      const newRoom = res?.room ? normalizeRoomContract(res.room) : null;
      if (Array.isArray(res?.sessions)) {
        const incomingById = new Map(
          res.sessions.map(normalizeRoomContract).filter(Boolean).map((r) => [r.id, r])
        );
        rooms = rooms.map((r) => (incomingById.has(r.id) ? { ...r, ...incomingById.get(r.id) } : r));
        for (const nr of incomingById.values()) {
          if (!rooms.some((r) => r.id === nr.id)) rooms = [...rooms, nr];
        }
      }
      if (newRoom && newRoom.id) {
        const idx = rooms.findIndex((r) => r.id === newRoom.id);
        if (idx >= 0) rooms[idx] = { ...rooms[idx], ...newRoom };
        else rooms = [...rooms, newRoom];
        sessionPopOpen = false;
        broadcastChannelsSync('agent-chat');
        toast(`已新建空白会话「${newRoom.name || '新会话'}」`, 'ok');
        await selectChannelInPlace(newRoom.id, { focusComposer: true, roomObj: newRoom });
        return newRoom;
      }
      return null;
    } catch (err) {
      if (!destroyed) toast(err?.message || '新建会话失败', 'danger');
      return null;
    } finally {
      sessionActionBusy = false;
    }
  }

  function openSlashHelpModal() {
    const customList = getCommandSkills();
    openModal({
      title: '⌨️ 快捷指令与操作说明',
      subtitle: '输入 / 即可呼出分组指令面板，支持拼写容错联想',
      width: 580,
      contentHtml: `
        <div class="ac-help-modal">
          <div class="ac-help-sec-title">内置指令</div>
          <div class="ac-help-list">
            ${BUILTIN_SLASH_COMMANDS.filter((c) => isBuiltinCommandAllowedInRoom(c, activeRoom())).map(
              (c) => `
              <div class="ac-help-row">
                <div class="ac-help-cmd-col">
                  <span class="ac-slash-badge cmd">指令</span>
                  <code class="ac-help-cmd">${esc(c.command)}${c.argsHint ? ` ${esc(c.argsHint)}` : ''}</code>
                </div>
                <div class="ac-help-desc-col">
                  <strong>${esc(c.title)}</strong>
                  <span>${esc(c.description)}</span>
                </div>
              </div>
            `
            ).join('')}
          </div>
          ${
            customList.length
              ? `
            <div class="ac-help-sec-title" style="margin-top:14px;">自定义 Skill (${customList.length})</div>
            <div class="ac-help-list">
              ${customList
                .slice(0, 10)
                .map(
                  (sk) => `
                <div class="ac-help-row">
                  <div class="ac-help-cmd-col">
                    <span class="ac-slash-badge skill">Skill</span>
                    <code class="ac-help-cmd">${esc(sk.command)}</code>
                  </div>
                  <div class="ac-help-desc-col">
                    <strong>${esc(sk.title)}</strong>
                    <span>${esc(sk.description || sk.prompt || '')}</span>
                  </div>
                </div>
              `
                )
                .join('')}
            </div>
          `
              : ''
          }
          <div class="ac-help-tips">
            <div><kbd>Enter</kbd> 发送消息 · <kbd>Shift + Enter</kbd> 换行 · <kbd>⌘K / Ctrl+K</kbd> 全局搜索历史对话</div>
            <div><kbd>/</kbd> 呼出指令/Skill 菜单 · <kbd>@</kbd> 在协作频道点名角色 · 点击顶部会话标题可随时切换多会话与归档箱</div>
          </div>
        </div>
      `,
    });
  }

  async function handleDispatchSubagent({
    parentRoomId = '',
    title = '',
    roleId = '',
    model = '',
    prompt = '',
    reuseSubagentId = '',
    forceNew = false,
    autoReuse = true,
    enterAfterDispatch = false,
  } = {}) {
    const curRm = activeRoom();
    const pid =
      String(parentRoomId || '').trim() ||
      (isSubagentRoom(curRm) ? curRm.parentRoomId || activeSubagentParentId : curRm?.id || '');
    const parentRm = rooms.find((r) => r.id === pid) || curRm;
    if (!pid || !isSingleChatParentRoom(parentRm)) {
      toast('仅单聊会话支持派发子代理；群聊请直接 @ 对应角色协作', 'warn');
      return null;
    }
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      toast('请填写要交给子代理处理的任务内容', 'warn');
      return null;
    }
    const cleanTitle = String(title || '').replace(/[\r\n\t]/g, ' ').trim();
    if (cleanTitle.length > 32) {
      toast('子代理名称不超过 32 个字符', 'warn');
      return null;
    }
    try {
      const payload = {
        prompt: cleanPrompt,
        ...(cleanTitle ? { title: cleanTitle } : {}),
        ...(roleId ? { roleId } : {}),
        ...(model ? { model } : {}),
        ...(reuseSubagentId && !forceNew ? { reuseSubagentId } : {}),
        forceNew: Boolean(forceNew),
        autoReuse: forceNew ? false : Boolean(autoReuse),
      };
      const res = await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(pid)}/subagents`, payload);
      if (destroyed) return null;
      const sub = res?.subagent ? upsertSubagentRoom({ ...res.subagent, parentRoomId: pid }) : null;
      collapsedSubagentParents.delete(pid);
      expandedSubagentParents.add(pid);
      refreshSessionRailDom();
      if (sub) {
        if (res?.reused) {
          toast(`已唤醒子代理「${sub.name || '子代理'}」继续处理（第 ${Math.max(1, Number(sub.reuseCount || 1))} 次复用）`, 'ok');
        } else {
          toast(`已启动子代理「${sub.name || '子代理'}」`, 'ok');
        }
      } else {
        toast('已派发子代理任务', 'ok');
      }
      if (enterAfterDispatch && sub?.id) {
        await enterSubagentView(sub.id, { focusComposer: false, roomObj: sub });
      } else if (activeRoomId === pid) {
        await fetchRoomMessages({ silent: true, scrollBottom: true });
        schedulePoll();
      }
      return res;
    } catch (err) {
      if (!destroyed) toast(err?.message || '派发子代理失败', 'danger');
      return null;
    }
  }

  function openSubagentDispatchModal({
    defaultForceNew = false,
    parentRoomId = '',
    initialPrompt = '',
    enterAfterDispatch = false,
  } = {}) {
    const curRm = activeRoom();
    const targetPid =
      String(parentRoomId || '').trim() ||
      (isSubagentRoom(curRm) ? curRm.parentRoomId || activeSubagentParentId : curRm?.id || '');
    const parentRm = rooms.find((r) => r.id === targetPid) || null;
    if (!targetPid || !isSingleChatParentRoom(parentRm)) {
      toast('仅单聊会话支持派发子代理；群聊请直接 @ 对应角色协作', 'warn');
      return;
    }
    const existingSubs = getSubagentsForParent(targetPid);
    const reusableSubs = existingSubs.filter(
      (s) => s && s.subagentSource !== 'acp_observed' && s.subagentState !== 'running'
    );
    const enabledRoles = roles.filter((r) => r && r.enabled !== false);
    const parentDmRid = isDmRoom(parentRm) ? getDmRoleIdFromRoom(parentRm) : '';
    const defaultRoleId =
      enabledRoles.find((r) => r.id === 'researcher')?.id ||
      (parentDmRid && enabledRoles.find((r) => r.id === parentDmRid)?.id) ||
      enabledRoles[0]?.id ||
      'chief';
    const availModels = models.filter((m) => m && m.available !== false);
    const canOfferReuse = reusableSubs.length > 0;
    const initMode = defaultForceNew || !canOfferReuse ? 'new' : 'reuse';

    openModal({
      title: '⑂ 派发 / 复用子代理',
      subtitle: `父会话：${getSessionDisplayTitle(parentRm)} · 独立子上下文执行，完成后待命可续聊`,
      width: 520,
      contentHtml: `
        <form id="acSubDispatchForm" class="ac-sub-modal-form">
          ${
            canOfferReuse
              ? `
            <div class="ac-sub-modal-field">
              <label class="ac-field-label">执行方式</label>
              <div class="ac-sub-mode-seg" role="radiogroup" aria-label="子代理执行方式">
                <button type="button" class="ac-sub-mode-btn ${initMode === 'reuse' ? 'active' : ''}" data-sub-mode="reuse">复用待命子代理 (${reusableSubs.length})</button>
                <button type="button" class="ac-sub-mode-btn ${initMode === 'new' ? 'active' : ''}" data-sub-mode="new">新开独立子代理</button>
              </div>
            </div>
            <div class="ac-sub-modal-field" id="acSubReusePickWrap" style="${initMode === 'reuse' ? '' : 'display:none;'}">
              <label class="ac-field-label" for="acSubReuseSelect">选择复用目标</label>
              <select id="acSubReuseSelect" class="ac-input">
                <option value="">自动匹配最合适的待命子代理</option>
                ${reusableSubs
                  .map(
                    (s) =>
                      `<option value="${esc(s.id)}">${esc(s.name || '子代理')}${s.reuseCount > 0 ? `（已复用 ×${s.reuseCount}）` : ''}${s.subagentSummary ? ` · ${esc(s.subagentSummary.slice(0, 28))}` : ''}</option>`
                  )
                  .join('')}
              </select>
            </div>
          `
              : ''
          }
          <div class="ac-sub-modal-row2">
            <div class="ac-sub-modal-field">
              <label class="ac-field-label" for="acSubTitleInp">子代理名称（可选）</label>
              <input type="text" id="acSubTitleInp" class="ac-input" maxlength="32" placeholder="如：代码调研员（留空自动生成）" autocomplete="off" />
            </div>
            <div class="ac-sub-modal-field">
              <label class="ac-field-label" for="acSubRoleSel">扮演角色</label>
              <select id="acSubRoleSel" class="ac-input">
                ${enabledRoles
                  .map(
                    (r) =>
                      `<option value="${esc(r.id)}" ${r.id === defaultRoleId ? 'selected' : ''}>${esc(r.name || r.id)}</option>`
                  )
                  .join('')}
              </select>
            </div>
          </div>
          ${
            availModels.length
              ? `
            <div class="ac-sub-modal-field">
              <label class="ac-field-label" for="acSubModelSel">指定模型（可选）</label>
              <select id="acSubModelSel" class="ac-input">
                <option value="">跟随所选角色默认模型</option>
                ${availModels
                  .map(
                    (m) => `<option value="${esc(m.id)}">${esc(shortModelName(m.id))}</option>`
                  )
                  .join('')}
              </select>
            </div>
          `
              : ''
          }
          <div class="ac-sub-modal-field">
            <label class="ac-field-label" for="acSubPromptInp">委派任务内容 <span style="color:var(--danger);">*</span></label>
            <textarea id="acSubPromptInp" class="ac-input ac-sub-prompt-ta" rows="4" required maxlength="8000" placeholder="描述希望子代理独立完成的调研、核查或分析任务…">${esc(initialPrompt)}</textarea>
          </div>
          <div class="ac-sub-modal-foot">
            <button type="button" class="ac-btn subtle" id="acSubCancelBtn">取消</button>
            <button type="submit" class="ac-btn primary" id="acSubSubmitBtn">${AC_ICONS.gitBranch}<span>派发子代理</span></button>
          </div>
        </form>
      `,
      onMount(bodyEl, { close }) {
        let mode = initMode;
        const promptEl = bodyEl.querySelector('#acSubPromptInp');
        const reuseWrap = bodyEl.querySelector('#acSubReusePickWrap');
        const submitBtn = bodyEl.querySelector('#acSubSubmitBtn');
        promptEl?.focus();
        bodyEl.querySelectorAll('[data-sub-mode]').forEach((btn) => {
          btn.addEventListener('click', () => {
            mode = btn.getAttribute('data-sub-mode') || 'new';
            bodyEl.querySelectorAll('[data-sub-mode]').forEach((b) => {
              b.classList.toggle('active', b === btn);
            });
            if (reuseWrap) reuseWrap.style.display = mode === 'reuse' ? '' : 'none';
          });
        });
        bodyEl.querySelector('#acSubCancelBtn')?.addEventListener('click', close);
        bodyEl.querySelector('#acSubDispatchForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const promptVal = String(promptEl?.value || '').trim();
          if (!promptVal) {
            toast('请填写要交给子代理处理的任务内容', 'warn');
            promptEl?.focus();
            return;
          }
          const titleVal = String(bodyEl.querySelector('#acSubTitleInp')?.value || '').trim();
          const roleVal = String(bodyEl.querySelector('#acSubRoleSel')?.value || '').trim();
          const modelVal = String(bodyEl.querySelector('#acSubModelSel')?.value || '').trim();
          const reuseIdVal =
            mode === 'reuse' ? String(bodyEl.querySelector('#acSubReuseSelect')?.value || '').trim() : '';
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<span>派发中…</span>';
          }
          const res = await handleDispatchSubagent({
            parentRoomId: targetPid,
            title: titleVal,
            roleId: roleVal,
            model: modelVal,
            prompt: promptVal,
            reuseSubagentId: reuseIdVal,
            forceNew: mode === 'new',
            autoReuse: mode === 'reuse',
            enterAfterDispatch,
          });
          if (res?.ok !== false && res) {
            close();
          } else if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = `${AC_ICONS.gitBranch}<span>派发子代理</span>`;
          }
        });
      },
    });
  }

  async function handleStopSubagent(subagentId) {
    const cleanId = String(subagentId || '').trim();
    if (!cleanId || subagentActionBusyId === cleanId) return;
    const sub = getSubagentById(cleanId);
    subagentActionBusyId = cleanId;
    try {
      await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(cleanId)}/stop`, {});
      if (destroyed) return;
      if (sub) {
        upsertSubagentRoom({ ...sub, subagentState: 'cancelled', runningCount: 0 });
      }
      toast(`已停止子代理「${sub?.name || '子代理'}」`, 'ok');
      refreshSessionRailDom();
      if (activeRoomId === cleanId) {
        await fetchRoomMessages({ silent: true, scrollBottom: false });
        render({ preserveFocus: true });
      } else if (sub?.parentRoomId && activeRoomId === sub.parentRoomId) {
        updateChatStageInPlace({ forceStream: true, scrollBottom: false, stickIfNearBottom: false });
      }
    } catch (err) {
      if (!destroyed) toast(err?.message || '停止子代理失败', 'danger');
    } finally {
      if (subagentActionBusyId === cleanId) subagentActionBusyId = '';
    }
  }

  async function handleSyncSubagentToParent(subagentId) {
    const cleanId = String(subagentId || '').trim();
    if (!cleanId || subagentActionBusyId === cleanId) return;
    const lastCompleted = [...messages]
      .reverse()
      .find((m) => m && m.senderType === 'agent' && m.status === 'completed' && String(m.content || '').trim());
    subagentActionBusyId = cleanId;
    const btnEl = hostEl.querySelector('#acBtnSubSyncParent');
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.innerHTML = '<span>同步中…</span>';
    }
    try {
      const res = await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(cleanId)}/sync-parent`, {
        ...(lastCompleted?.id ? { messageId: lastCompleted.id } : {}),
      });
      if (destroyed) return;
      const syncKey = `${cleanId}:${lastCompleted?.id || 'latest'}`;
      syncedSubagentKeys.add(syncKey);
      if (res?.alreadySynced) {
        toast('该条结论已同步到父会话，无需重复同步', 'info');
      } else {
        toast('已将子代理结论同步回父会话', 'ok');
      }
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.classList.remove('primary');
        btnEl.classList.add('subtle');
        btnEl.innerHTML = `${AC_ICONS.check}<span>已同步</span>`;
      }
    } catch (err) {
      if (!destroyed) {
        toast(err?.message || '同步结论失败，请重试', 'danger');
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.innerHTML = `${AC_ICONS.reply}<span>同步结论回父会话</span>`;
        }
      }
    } finally {
      if (subagentActionBusyId === cleanId) subagentActionBusyId = '';
    }
  }

  async function handleConvertAcpToNative(subagentId) {
    const cleanId = String(subagentId || '').trim();
    if (!cleanId || subagentActionBusyId === cleanId) return;
    subagentActionBusyId = cleanId;
    const btnEl = hostEl.querySelector('#acBtnConvertAcpNative');
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.innerHTML = '<span>转换中…</span>';
    }
    try {
      const res = await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(cleanId)}/convert-native`, {});
      if (destroyed) return;
      const nextSub = res?.subagent ? upsertSubagentRoom(res.subagent) : null;
      if (!nextSub || !nextSub.id) {
        toast('创建原生子代理失败', 'danger');
        return;
      }
      if (nextSub.parentRoomId) {
        collapsedSubagentParents.delete(nextSub.parentRoomId);
        expandedSubagentParents.add(nextSub.parentRoomId);
      }
      refreshSessionRailDom();
      toast(`已基于原任务摘要创建可续聊子代理「${nextSub.name || '子代理'}」`, 'ok');
      await enterSubagentView(nextSub.id, { focusComposer: true, roomObj: nextSub });
    } catch (err) {
      if (!destroyed) {
        toast(err?.message || '转原生子代理失败', 'danger');
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.innerHTML = `${AC_ICONS.gitBranch}<span>转原生子代理继续</span>`;
        }
      }
    } finally {
      if (subagentActionBusyId === cleanId) subagentActionBusyId = '';
    }
  }

  async function handleDeleteSubagent(subagentId) {
    const cleanId = String(subagentId || '').trim();
    if (!cleanId || subagentActionBusyId === cleanId) return;
    const sub = getSubagentById(cleanId);
    const title = sub?.name || '子代理';
    const ok = await confirmAction({
      title: '删除子代理',
      message: `确定删除子代理「${title}」及其对话记录吗？此操作不可撤销。`,
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!ok || destroyed) return;
    subagentActionBusyId = cleanId;
    try {
      await apiDelete(`/api/agent-chat/rooms/${encodeURIComponent(cleanId)}`);
      if (destroyed) return;
      const parentId = sub?.parentRoomId || activeSubagentParentId || '';
      removeSubagentRoom(cleanId, parentId);
      toast(`已删除子代理「${title}」`, 'ok');
      if (activeRoomId === cleanId) {
        subagentActionBusyId = '';
        await returnToParentRoom();
        return;
      }
      refreshSessionRailDom();
      if (parentId && activeRoomId === parentId) {
        updateChatStageInPlace({ forceStream: true, scrollBottom: false, stickIfNearBottom: false });
      }
    } catch (err) {
      if (!destroyed) toast(err?.message || '删除子代理失败', 'danger');
    } finally {
      if (subagentActionBusyId === cleanId) subagentActionBusyId = '';
    }
  }

  async function executeBuiltinSlashCommand(command, args = '') {
    const key = String(command || '').trim().toLowerCase().replace(/^\/+/, '');
    const rest = String(args || '').trim();
    if (key === 'subagent') {
      const curRm = activeRoom();
      if (isSubagentRoom(curRm)) {
        toast('子代理内暂不支持嵌套派发孙代理，请返回父会话操作', 'warn');
        return true;
      }
      if (!isSingleChatParentRoom(curRm)) {
        toast('仅单聊会话支持子代理独立视图；群聊请直接 @ 对应角色协作', 'warn');
        return true;
      }
      if (!rest) {
        openSubagentDispatchModal();
        return true;
      }
      let forceNew = false;
      let promptPart = rest;
      const flagMatch = rest.match(/^(--new|-n)(?:\s+([\s\S]*))?$/i);
      if (flagMatch) {
        forceNew = true;
        promptPart = String(flagMatch[2] || '').trim();
      }
      if (!promptPart) {
        openSubagentDispatchModal({ defaultForceNew: forceNew });
        return true;
      }
      await handleDispatchSubagent({ prompt: promptPart, forceNew, autoReuse: !forceNew });
      return true;
    }
    if (key === 'btw') {
      openBtwWidget({ initialQuestion: rest });
      return true;
    }
    if (key === 'clear') {
      await handleClearContextCommand(rest);
      return true;
    }
    if (key === 'new') {
      await handleCreateNewSession({ name: rest });
      return true;
    }
    if (key === 'compact') {
      await handleCompactContext('');
      return true;
    }
    if (key === 'stop') {
      await handleStopGenerationCommand();
      return true;
    }
    if (key === 'help') {
      openSlashHelpModal();
      return true;
    }
    return false;
  }

  // ---- Multi-Session Switcher & Archive Popover (assistant & dm) ----
  function getSessionDisplayTitle(roomObj) {
    if (!roomObj) return '当前会话';
    if (roomObj.id === ASSISTANT_ROOM_ID) {
      const nm = String(roomObj.name || '').trim();
      return !nm || nm === '主助理 · 小黑' ? '默认会话' : nm;
    }
    return String(roomObj.name || '未命名会话').trim();
  }

  async function fetchSessionsForCurrentGroup({ silent = false } = {}) {
    const curRoom = getEffectiveParentRoom(activeRoom()) || activeRoom();
    const groupId = getRoomSessionGroupId(curRoom);
    if (!groupId) return;
    if (!silent) {
      sessionPopLoading = true;
      syncSessionPopoverInPlace();
    }
    try {
      const res = await apiGet(
        `/api/agent-chat/sessions?groupId=${encodeURIComponent(groupId)}&includeArchived=1`
      );
      if (destroyed) return;
      if (res?.subagentsByParent && typeof res.subagentsByParent === 'object') {
        hydrateSubagentsByParent(res.subagentsByParent);
      }
      const normList = (arr) =>
        (Array.isArray(arr) ? arr.map(normalizeRoomContract).filter((r) => Boolean(r && !isSubagentRoom(r))) : []);
      const active = normList(res?.active);
      const archived = normList(res?.archived);
      const sessions = normList(res?.sessions);
      const mergedAll = sessions.length ? sessions : [...active, ...archived];
      sessionPopData = {
        groupId,
        active: active.length ? active : mergedAll.filter((s) => !s.archived),
        archived: archived.length ? archived : mergedAll.filter((s) => s.archived),
        sessions: mergedAll,
      };
      // Sync active sessions into local rooms cache so badges & previews stay fresh
      for (const s of mergedAll) {
        const idx = rooms.findIndex((r) => r.id === s.id);
        if (idx >= 0) rooms[idx] = { ...rooms[idx], ...s };
        else if (!s.archived || s.id === activeRoomId) rooms = [...rooms, s];
      }
      broadcastChannelsSync('agent-chat');
    } catch (err) {
      if (!destroyed && !silent) toast(err?.message || '加载会话列表失败', 'danger');
    } finally {
      sessionPopLoading = false;
      syncSessionPopoverInPlace();
    }
  }

  function renderSubagentRailItemHtml(sub) {
    const isCur = sub.id === activeRoomId;
    const isUnreadDone = !isCur && unreadDoneSubagentIds.has(sub.id);
    const meta = getSubagentStateMeta(sub.subagentState, sub.subagentSource, isUnreadDone);
    const isRunning = meta.state === 'running';
    const isAcp = sub.subagentSource === 'acp_observed';
    const title = String(sub.name || '子代理').trim();
    const rightTag =
      isRunning
        ? '运行中'
        : meta.state === 'failed'
          ? '失败'
          : isAcp
            ? 'ACP'
            : Number(sub.reuseCount || 0) > 0
              ? `×${sub.reuseCount}`
              : meta.railTag;
    const tagToneCls =
      isRunning
        ? 'is-running'
        : meta.state === 'failed'
          ? 'is-failed'
          : isAcp
            ? 'is-acp'
            : isUnreadDone
              ? 'is-done'
              : Number(sub.reuseCount || 0) > 0
                ? 'is-reuse'
                : 'is-standby';
    const tooltip = [title, meta.label, sub.subagentSummary ? sub.subagentSummary.slice(0, 60) : '']
      .filter(Boolean)
      .join(' · ');

    return `
      <div
        class="ac-sub-row ${isCur ? 'is-current' : ''} ${isRunning ? 'is-running' : ''} ${isUnreadDone ? 'is-done-unread' : ''} ${meta.cls}"
        data-sub-row-id="${esc(sub.id)}"
      >
        <button
          type="button"
          class="ac-sub-row-main"
          data-enter-subagent="${esc(sub.id)}"
          title="${esc(tooltip)}"
        >
          <span class="ac-t3-dot ${meta.dotCls}" aria-hidden="true"></span>
          <span class="ac-sub-row-name">${esc(title)}</span>
          <span class="ac-sub-row-tag mono ${tagToneCls}">${esc(rightTag)}</span>
        </button>
        <div class="ac-sub-row-actions">
          ${
            isRunning
              ? `<button type="button" class="ac-sess-act-btn is-danger" data-stop-subagent="${esc(sub.id)}" title="停止子代理" aria-label="停止子代理">${AC_ICONS.stopSquare}</button>`
              : `<button type="button" class="ac-sess-act-btn is-danger" data-delete-subagent="${esc(sub.id)}" title="删除子代理" aria-label="删除子代理">${AC_ICONS.trash}</button>`
          }
        </div>
      </div>
    `;
  }

  function renderSessionRowItemHtml(s) {
    const curRoom = activeRoom();
    const curInSub = isSubagentRoom(curRoom);
    const isCur = s.id === activeRoomId;
    const isParentOfActiveSub =
      curInSub && (s.id === curRoom?.parentRoomId || s.id === activeSubagentParentId);
    const isMainProtected = s.id === ASSISTANT_ROOM_ID;
    const title = getSessionDisplayTitle(s);
    const rawPreview = stripMarkdownForPreview(s.lastMessagePreview || '');
    const msgCnt = Math.max(0, Number(s.messageCount || 0));
    const relTime = fmtShortRelTime(s.updatedAt || s.createdAt);
    const isForked = s.origin === 'fork';
    const subs = isSingleChatParentRoom(s) ? getSubagentsForParent(s.id) : [];
    const hasSubs = subs.length > 0;
    const subsExpanded = hasSubs && isParentSubagentsExpanded(s.id, subs);
    const anySubRunning = subs.some((sub) => sub.subagentState === 'running');
    const anySubUnreadDone = subs.some((sub) => sub.id !== activeRoomId && unreadDoneSubagentIds.has(sub.id));
    const isRunning = Number(s.runningCount || 0) > 0 || runningAlertSessionIds.has(s.id) || (!subsExpanded && anySubRunning);
    const isDoneAlert = !isCur && (completedAlertSessionIds.has(s.id) || Number(s.unreadCount || 0) > 0 || (!subsExpanded && anySubUnreadDone));
    const statusDotHtml = isRunning
      ? `<span class="ac-t3-dot is-running" title="运行中"></span>`
      : isDoneAlert
        ? `<span class="ac-t3-dot is-done" title="有新回复 / 已完成"></span>`
        : isForked
          ? `<span class="ac-sess-fork-ico" title="分支会话">${AC_ICONS.gitBranch}</span>`
          : `<span class="ac-t3-dot is-idle" aria-hidden="true"></span>`;

    const subTreeHtml =
      subsExpanded
        ? `
          <div class="ac-sub-tree" data-sub-tree-parent="${esc(s.id)}">
            ${subs.map((sub) => renderSubagentRailItemHtml(sub)).join('')}
          </div>
        `
        : '';

    return `
      <div class="ac-sess-node ${hasSubs ? 'has-subagents' : ''} ${subsExpanded ? 'is-sub-expanded' : ''}">
        <div class="ac-sess-row ${isCur ? 'is-current' : ''} ${isParentOfActiveSub ? 'is-parent-active' : ''} ${s.archived ? 'is-archived' : ''} ${isDoneAlert ? 'is-done-unread' : ''} ${isRunning ? 'is-running' : ''}" data-sess-row-id="${esc(s.id)}">
          ${
            hasSubs
              ? `<button type="button" class="ac-sess-sub-fold" data-toggle-sub-tree="${esc(s.id)}" aria-expanded="${String(subsExpanded)}" title="${subsExpanded ? '收起子代理' : `展开 ${subs.length} 个子代理`}">${subsExpanded ? '▾' : '▸'}</button>`
              : ''
          }
          <button type="button" class="ac-sess-row-main ${hasSubs ? 'has-fold' : ''}" data-select-session="${esc(s.id)}" title="${esc(title)}">
            <div class="ac-sess-row-top">
              ${statusDotHtml}
              <span class="ac-sess-row-title">${esc(title)}</span>
              ${
                hasSubs
                  ? `<span class="ac-sess-sub-badge mono ${anySubRunning ? 'is-running' : ''}" title="${subs.length} 个子代理">⑂ ${subs.length}</span>`
                  : ''
              }
              <span class="ac-sess-row-time mono">${esc(isRunning ? '运行中' : isDoneAlert ? '已完成' : relTime)}</span>
            </div>
            <div class="ac-sess-row-sub">
              <span class="ac-sess-row-preview">${esc(rawPreview || (msgCnt > 0 ? `${msgCnt} 条消息` : '空白对话'))}</span>
              ${msgCnt > 0 ? `<span class="ac-sess-row-cnt mono">${msgCnt}</span>` : ''}
            </div>
          </button>
          <div class="ac-sess-row-actions">
            <button type="button" class="ac-sess-act-btn" data-rename-session="${esc(s.id)}" title="重命名" aria-label="重命名会话">${AC_ICONS.pencil}</button>
            <button type="button" class="ac-sess-act-btn" data-toggle-archive-session="${esc(s.id)}" data-next-archived="${s.archived ? '0' : '1'}" title="${s.archived ? '恢复到活跃会话' : '归档会话'}" aria-label="${s.archived ? '恢复为活跃会话' : '归档会话'}">${s.archived ? AC_ICONS.reply : AC_ICONS.archive}</button>
            ${
              isMainProtected
                ? ''
                : `<button type="button" class="ac-sess-act-btn is-danger" data-delete-session="${esc(s.id)}" title="删除会话" aria-label="删除会话">${AC_ICONS.trash}</button>`
            }
          </div>
        </div>
        ${subTreeHtml}
      </div>
    `;
  }

  function renderSessionPopoverInnerHtml() {
    const curRoom = getEffectiveParentRoom(activeRoom()) || activeRoom();
    const curGroupId = getRoomSessionGroupId(curRoom);
    const localGroupRooms = rooms
      .filter((r) => !isSubagentRoom(r) && getRoomSessionGroupId(r) === curGroupId)
      .sort((a, b) => (Date.parse(b.updatedAt || b.createdAt || '') || 0) - (Date.parse(a.updatedAt || a.createdAt || '') || 0));
    const useFetched = sessionPopData.groupId === curGroupId && (sessionPopData.active.length || sessionPopData.archived.length || !sessionPopLoading);
    const activeList = useFetched ? sessionPopData.active : localGroupRooms.filter((r) => !r.archived);
    const archivedList = useFetched ? sessionPopData.archived : localGroupRooms.filter((r) => r.archived);
    const q = sessionPopFilter.trim().toLowerCase();
    const matchFn = (s) => {
      if (!q) return true;
      if (
        String(s.name || '').toLowerCase().includes(q) ||
        String(s.lastMessagePreview || '').toLowerCase().includes(q)
      ) {
        return true;
      }
      const subs = getSubagentsForParent(s.id);
      return subs.some(
        (sub) =>
          String(sub.name || '').toLowerCase().includes(q) ||
          String(sub.subagentSummary || '').toLowerCase().includes(q)
      );
    };
    const filteredActive = activeList.filter(matchFn);
    const filteredArchived = archivedList.filter(matchFn);

    const activeRowsHtml =
      sessionPopLoading && !activeList.length
        ? `<div class="ac-sess-empty">正在加载…</div>`
        : filteredActive.length
          ? filteredActive.map((s) => renderSessionRowItemHtml(s)).join('')
          : `<div class="ac-sess-empty">${q ? '无匹配会话' : '暂无活跃会话'}</div>`;

    const showArchived = Boolean(sessionArchivedFoldOpen || (q && filteredArchived.length > 0));
    const archivedSectionHtml =
      archivedList.length > 0 || showArchived
        ? `
          <div class="ac-sess-archived-wrap ${showArchived ? 'is-open' : ''}">
            <button type="button" class="ac-sess-archived-toggle" data-toggle-archived-fold="1" aria-expanded="${String(showArchived)}">
              <span class="ac-sess-arch-chev" aria-hidden="true">${showArchived ? '▾' : '▸'}</span>
              ${AC_ICONS.archive}
              <span>已归档</span>
              <span class="ac-sess-arch-cnt mono">${filteredArchived.length}</span>
            </button>
            ${
              showArchived
                ? `<div class="ac-sess-archived-list">${
                    filteredArchived.length
                      ? filteredArchived.map((s) => renderSessionRowItemHtml(s)).join('')
                      : `<div class="ac-sess-empty">暂无已归档会话</div>`
                  }</div>`
                : ''
            }
          </div>
        `
        : '';

    return `
      <div class="ac-sess-search-wrap">
        <span class="ac-sess-search-ico" aria-hidden="true">${AC_ICONS.search}</span>
        <input
          type="text"
          id="acSessionFilterInput"
          class="ac-sess-filter-input"
          placeholder="搜索会话…"
          value="${esc(sessionPopFilter)}"
          autocomplete="off"
          aria-label="搜索会话"
        />
        ${
          sessionPopFilter
            ? `<button type="button" class="ac-sess-filter-clear" data-clear-sess-filter="1" aria-label="清空搜索">✕</button>`
            : ''
        }
      </div>
      <div class="ac-sess-list" id="acSessionList">
        ${activeRowsHtml}
        ${archivedSectionHtml}
      </div>
    `;
  }

  function bindSessionPopoverEvents(popEl) {
    if (!popEl) return;
    const filterInp = popEl.querySelector('#acSessionFilterInput');
    if (filterInp) {
      filterInp.addEventListener('input', (e) => {
        sessionPopFilter = e.target.value;
        const caretPos = e.target.selectionStart;
        syncSessionPopoverInPlace({ preserveFilterFocus: true, filterCaret: caretPos });
      });
    }
    popEl.querySelectorAll('[data-clear-sess-filter]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        sessionPopFilter = '';
        syncSessionPopoverInPlace({ preserveFilterFocus: true });
      });
    });
    popEl.querySelectorAll('[data-toggle-archived-fold]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        sessionArchivedFoldOpen = !sessionArchivedFoldOpen;
        syncSessionPopoverInPlace();
      });
    });
    popEl.querySelectorAll('[data-new-session]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleCreateNewSession({});
      });
    });
    popEl.querySelectorAll('[data-sess-tab]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        sessionPopTab = btn.getAttribute('data-sess-tab') || 'active';
        syncSessionPopoverInPlace();
      });
    });
    popEl.querySelectorAll('[data-select-session]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const sid = btn.getAttribute('data-select-session') || '';
        if (!sid) return;
        const found =
          sessionPopData.sessions.find((s) => s.id === sid) ||
          sessionPopData.active.find((s) => s.id === sid) ||
          sessionPopData.archived.find((s) => s.id === sid) ||
          rooms.find((r) => r.id === sid) ||
          null;
        sessionPopOpen = false;
        syncSessionPopoverInPlace();
        await selectChannelInPlace(sid, { focusComposer: !found?.archived, roomObj: found });
      });
    });
    popEl.querySelectorAll('[data-rename-session]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sid = btn.getAttribute('data-rename-session') || '';
        if (sid) openRenameSessionModal(sid);
      });
    });
    popEl.querySelectorAll('[data-toggle-archive-session]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sid = btn.getAttribute('data-toggle-archive-session') || '';
        const nextArch = btn.getAttribute('data-next-archived') === '1';
        if (sid) handleArchiveSession(sid, nextArch);
      });
    });
    popEl.querySelectorAll('[data-delete-session]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sid = btn.getAttribute('data-delete-session') || '';
        if (sid) handleDeleteSession(sid);
      });
    });
    popEl.querySelectorAll('[data-toggle-sub-tree]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const pid = btn.getAttribute('data-toggle-sub-tree') || '';
        if (!pid) return;
        const currentlyExp = isParentSubagentsExpanded(pid);
        if (currentlyExp) {
          expandedSubagentParents.delete(pid);
          collapsedSubagentParents.add(pid);
        } else {
          collapsedSubagentParents.delete(pid);
          expandedSubagentParents.add(pid);
        }
        refreshSessionRailDom();
      });
    });
    popEl.querySelectorAll('[data-enter-subagent]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const subId = btn.getAttribute('data-enter-subagent') || '';
        if (!subId) return;
        sessionPopOpen = false;
        enterSubagentView(subId, { focusComposer: false });
      });
    });
    popEl.querySelectorAll('[data-stop-subagent]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const subId = btn.getAttribute('data-stop-subagent') || '';
        if (subId) handleStopSubagent(subId);
      });
    });
    popEl.querySelectorAll('[data-delete-subagent]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const subId = btn.getAttribute('data-delete-subagent') || '';
        if (subId) handleDeleteSubagent(subId);
      });
    });
  }

  function refreshSessionRailDom(opts = {}) {
    syncSessionPopoverInPlace(opts);
  }

  function syncSessionPopoverInPlace({ preserveFilterFocus = false, filterCaret = null } = {}) {
    const railBody = hostEl.querySelector('#acSessionRailBody');
    if (railBody) {
      railBody.innerHTML = renderSessionPopoverInnerHtml();
      bindSessionPopoverEvents(railBody);
      if (preserveFilterFocus) {
        const inp = railBody.querySelector('#acSessionFilterInput');
        if (inp) {
          inp.focus();
          if (typeof filterCaret === 'number') {
            try {
              inp.setSelectionRange(filterCaret, filterCaret);
            } catch {
              // ignore
            }
          }
        }
      }
    }
    const popEl = hostEl.querySelector('#acSessionPop');
    const triggerBtn = hostEl.querySelector('#acBtnSessionSwitch');
    if (triggerBtn) {
      triggerBtn.setAttribute('aria-expanded', String(sessionPopOpen));
      triggerBtn.classList.toggle('is-open', sessionPopOpen);
    }
    if (!popEl) return;
    popEl.classList.toggle('open', sessionPopOpen);
    if (!sessionPopOpen) return;
    popEl.innerHTML = renderSessionPopoverInnerHtml();
    bindSessionPopoverEvents(popEl);
  }

  function toggleSessionPopover(forceState = null) {
    sessionPopOpen = forceState !== null ? Boolean(forceState) : !sessionPopOpen;
    if (sessionPopOpen) {
      const curRoom = activeRoom();
      sessionPopTab = curRoom?.archived ? 'archived' : 'active';
      sessionPopFilter = '';
      syncSessionPopoverInPlace();
      fetchSessionsForCurrentGroup({ silent: false });
    } else {
      syncSessionPopoverInPlace();
    }
  }

  function openRenameSessionModal(sessionId) {
    const target =
      sessionPopData.sessions.find((s) => s.id === sessionId) ||
      rooms.find((r) => r.id === sessionId);
    if (!target) return;
    openModal({
      title: '✎ 重命名会话',
      width: 420,
      contentHtml: `
        <form id="acRenameSessionForm" style="display:flex;flex-direction:column;gap:12px;">
          <div>
            <label class="ac-field-label" for="acRenameSessionInput">会话标题</label>
            <input type="text" id="acRenameSessionInput" class="ac-input" maxlength="60" required value="${esc(target.name || '')}" placeholder="输入新的会话名称…" />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="ac-btn subtle" id="acRenameSessionCancel">取消</button>
            <button type="submit" class="ac-btn primary">保存名称</button>
          </div>
        </form>
      `,
      onMount(bodyEl, { close }) {
        const inp = bodyEl.querySelector('#acRenameSessionInput');
        inp?.focus();
        inp?.select();
        bodyEl.querySelector('#acRenameSessionCancel')?.addEventListener('click', close);
        bodyEl.querySelector('#acRenameSessionForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const nextName = String(inp?.value || '').trim();
          if (!nextName) return;
          close();
          await handlePatchRoom(sessionId, { name: nextName }, `已将会话重命名为「${nextName}」`);
          if (sessionPopOpen) fetchSessionsForCurrentGroup({ silent: true });
        });
      },
    });
  }

  async function handleArchiveSession(sessionId, nextArchived) {
    if (!sessionId || sessionActionBusy) return;
    const targetRoom =
      sessionPopData.sessions.find((s) => s.id === sessionId) ||
      rooms.find((r) => r.id === sessionId) ||
      activeRoom();
    const groupId = getRoomSessionGroupId(targetRoom);
    sessionActionBusy = true;
    try {
      const updated = await patchChannelRoom(sessionId, { archived: Boolean(nextArchived) });
      if (destroyed) return;
      if (updated) {
        const idx = rooms.findIndex((r) => r.id === updated.id);
        if (idx >= 0) rooms[idx] = { ...rooms[idx], ...updated };
        else rooms = [...rooms, updated];
      }
      broadcastChannelsSync('agent-chat');
      toast(nextArchived ? '会话已归档至归档箱' : '会话已恢复为活跃状态', 'ok');

      // When archiving the currently active session, smoothly switch to next active session in the group or create a fresh one
      if (nextArchived && sessionId === activeRoomId && groupId) {
        let nextActive = null;
        try {
          const listRes = await apiGet(
            `/api/agent-chat/sessions?groupId=${encodeURIComponent(groupId)}&includeArchived=1`
          );
          if (destroyed) return;
          const activeFromApi = (Array.isArray(listRes?.active) ? listRes.active : [])
            .map(normalizeRoomContract)
            .filter((r) => r && !r.archived && r.id !== sessionId);
          nextActive = activeFromApi[0] || null;
        } catch {
          nextActive =
            rooms.find((r) => getRoomSessionGroupId(r) === groupId && !r.archived && r.id !== sessionId) || null;
        }
        sessionActionBusy = false;
        sessionPopOpen = false;
        if (nextActive) {
          await selectChannelInPlace(nextActive.id, { focusComposer: true, roomObj: nextActive });
        } else {
          await handleCreateNewSession({});
        }
        return;
      }

      if (sessionPopOpen) {
        await fetchSessionsForCurrentGroup({ silent: true });
      }
      render({ preserveFocus: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || (nextArchived ? '归档会话失败' : '恢复会话失败'), 'danger');
    } finally {
      sessionActionBusy = false;
    }
  }

  async function handleDeleteSession(sessionId) {
    if (!sessionId || sessionId === ASSISTANT_ROOM_ID || sessionActionBusy) return;
    const target =
      sessionPopData.sessions.find((s) => s.id === sessionId) ||
      rooms.find((r) => r.id === sessionId);
    const title = getSessionDisplayTitle(target);
    const ok = await confirmAction({
      title: '删除会话',
      message: `确定永久删除会话「${title}」及其全部消息记录吗？此操作不可撤销。`,
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!ok || destroyed) return;
    const groupId = getRoomSessionGroupId(target);
    sessionActionBusy = true;
    try {
      await apiDelete(`/api/agent-chat/rooms/${encodeURIComponent(sessionId)}`);
      if (destroyed) return;
      rooms = rooms.filter((r) => r.id !== sessionId);
      broadcastChannelsSync('agent-chat');
      toast(`已删除会话「${title}」`, 'ok');
      if (sessionId === activeRoomId) {
        const fallback =
          rooms.find((r) => groupId && getRoomSessionGroupId(r) === groupId && !r.archived) ||
          rooms.find((r) => isAssistantRoom(r) && !r.archived) ||
          rooms[0];
        sessionActionBusy = false;
        sessionPopOpen = false;
        if (fallback) {
          await selectChannelInPlace(fallback.id, { focusComposer: false });
        } else {
          await fetchBootstrap({ silent: false });
        }
        return;
      }
      if (sessionPopOpen) {
        await fetchSessionsForCurrentGroup({ silent: true });
      }
      render({ preserveFocus: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '删除会话失败', 'danger');
    } finally {
      sessionActionBusy = false;
    }
  }

  // ---- History Search Modal (GET /api/agent-chat/search) ----
  function openHistorySearchModal() {
    let scope = 'all'; // 'all' | 'current' | 'archived'
    let queryText = '';
    let searchTimer = null;
    let reqSeq = 0;
    let loadingSearch = false;
    let lastResult = null;
    let searchError = '';

    const kindBadgeHtml = (item) => {
      if (item.roomKind === 'assistant') return '<span class="ac-pill blue">小黑</span>';
      if (item.roomKind === 'dm') return '<span class="ac-pill teal">私聊</span>';
      return '<span class="ac-pill indigo">#频道</span>';
    };

    const renderResultsHtml = () => {
      if (searchError) {
        return `<div class="ac-search-state is-error">${esc(searchError)}</div>`;
      }
      if (!queryText.trim()) {
        return `
          <div class="ac-search-state">
            <div class="ac-search-state-ico">${AC_ICONS.search}</div>
            <div class="ac-search-state-title">搜索全部历史对话、私聊与已归档会话</div>
            <div class="ac-search-state-sub">命中已折叠的 /clear 上下文段时，点击结果将自动展开并高亮定位</div>
          </div>
        `;
      }
      if (loadingSearch && !lastResult) {
        return `<div class="ac-search-state">正在检索历史消息…</div>`;
      }
      const items = Array.isArray(lastResult?.items) ? lastResult.items : [];
      if (!items.length) {
        return `<div class="ac-search-state">未找到包含「${esc(queryText.trim())}」的历史消息</div>`;
      }
      return `
        <div class="ac-search-summary">
          <span>找到 <strong class="mono">${Number(lastResult?.total ?? items.length)}</strong> 条匹配结果${loadingSearch ? '（更新中…）' : ''}</span>
        </div>
        <div class="ac-search-list">
          ${items
            .map(
              (it, idx) => `
            <button type="button" class="ac-search-item" data-search-hit-idx="${idx}">
              <div class="ac-search-item-head">
                ${kindBadgeHtml(it)}
                <span class="ac-search-room-name">${esc(it.roomName || it.roomId)}</span>
                ${it.roomArchived ? '<span class="ac-pill warn">已归档</span>' : ''}
                ${it.segmentDividerId ? '<span class="ac-pill">历史折叠段</span>' : ''}
                <span class="ac-search-time">${esc(fmtRelative(it.createdAt))}</span>
              </div>
              <div class="ac-search-item-body">
                <span class="ac-search-sender">${esc(it.senderType === 'user' ? '杰' : it.senderName || it.roleId || 'Agent')}</span>
                <span class="ac-search-snippet">${highlightSearchSnippet(it.snippet || '', queryText)}</span>
              </div>
            </button>
          `
            )
            .join('')}
        </div>
      `;
    };

    openModal({
      title: '🔍 搜索历史对话',
      width: 640,
      contentHtml: `
        <div class="ac-search-modal">
          <div class="ac-search-bar">
            <span class="ac-search-bar-ico">${AC_ICONS.search}</span>
            <input
              type="text"
              id="acSearchQueryInput"
              class="ac-search-input"
              placeholder="输入关键词搜索全部会话、私聊与已归档对话…"
              autocomplete="off"
              spellcheck="false"
            />
            <button type="button" class="ac-search-clear-btn" id="acSearchClearBtn" style="display:none;" aria-label="清空搜索词">✕</button>
          </div>
          <div class="ac-search-scopes" role="tablist" aria-label="搜索范围">
            <button type="button" class="ac-search-scope-chip active" data-search-scope="all">全部对话</button>
            <button type="button" class="ac-search-scope-chip" data-search-scope="current" ${activeRoomId ? '' : 'disabled'}>当前会话</button>
            <button type="button" class="ac-search-scope-chip" data-search-scope="archived">已归档</button>
          </div>
          <div class="ac-search-results" id="acSearchResults">${renderResultsHtml()}</div>
        </div>
      `,
      onMount(bodyEl, { close }) {
        const inputEl = bodyEl.querySelector('#acSearchQueryInput');
        const clearBtn = bodyEl.querySelector('#acSearchClearBtn');
        const resultsEl = bodyEl.querySelector('#acSearchResults');

        const paintResults = () => {
          if (!resultsEl) return;
          resultsEl.innerHTML = renderResultsHtml();
          const items = Array.isArray(lastResult?.items) ? lastResult.items : [];
          resultsEl.querySelectorAll('[data-search-hit-idx]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const idx = Number(btn.getAttribute('data-search-hit-idx'));
              const item = items[idx];
              if (!item || !item.roomId) return;
              close();
              const stubRoom = {
                id: item.roomId,
                name: item.roomName || item.roomId,
                kind: item.roomKind || 'channel',
                sessionGroupId: item.sessionGroupId || '',
                archived: Boolean(item.roomArchived),
              };
              if (pageMode !== 'chat' && typeof ctx?.navigate === 'function') {
                ctx.navigate('agent-chat', { roomId: item.roomId, jumpMsgId: item.messageId });
                return;
              }
              await selectChannelInPlace(item.roomId, {
                jumpMsgId: item.messageId,
                roomObj: stubRoom,
                expandSegmentDividerId: item.segmentDividerId || '',
                useJumpHighlight: true,
                focusComposer: false,
              });
            });
          });
        };

        const runSearch = async () => {
          const q = queryText.trim();
          const mySeq = ++reqSeq;
          searchError = '';
          if (!q) {
            loadingSearch = false;
            lastResult = null;
            paintResults();
            return;
          }
          loadingSearch = true;
          paintResults();
          try {
            const params = new URLSearchParams({ q, scope, limit: '40' });
            if (scope === 'current' && activeRoomId) params.set('roomId', activeRoomId);
            const data = await apiGet(`/api/agent-chat/search?${params.toString()}`);
            if (mySeq !== reqSeq) return;
            lastResult = data || { items: [], total: 0 };
          } catch (err) {
            if (mySeq !== reqSeq) return;
            searchError = err?.message || '搜索请求失败，请稍后重试';
          } finally {
            if (mySeq === reqSeq) {
              loadingSearch = false;
              paintResults();
            }
          }
        };

        const scheduleSearch = () => {
          if (searchTimer) clearTimeout(searchTimer);
          searchTimer = setTimeout(runSearch, 220);
        };

        inputEl?.focus();
        inputEl?.addEventListener('input', (e) => {
          queryText = e.target.value;
          if (clearBtn) clearBtn.style.display = queryText ? '' : 'none';
          scheduleSearch();
        });
        inputEl?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (searchTimer) clearTimeout(searchTimer);
            runSearch();
          }
        });
        clearBtn?.addEventListener('click', () => {
          queryText = '';
          if (inputEl) {
            inputEl.value = '';
            inputEl.focus();
          }
          clearBtn.style.display = 'none';
          runSearch();
        });
        bodyEl.querySelectorAll('[data-search-scope]').forEach((chip) => {
          chip.addEventListener('click', () => {
            scope = chip.getAttribute('data-search-scope') || 'all';
            bodyEl.querySelectorAll('[data-search-scope]').forEach((c) => {
              c.classList.toggle('active', c.getAttribute('data-search-scope') === scope);
            });
            if (queryText.trim()) {
              if (searchTimer) clearTimeout(searchTimer);
              runSearch();
            }
          });
        });
      },
    });
  }

  // ---- /btw Floating Side-Chat Widget (in-memory only, never persisted) ----
  function renderBtwMessagesHtml() {
    if (!btwMessages.length && !btwBusy) {
      return `
        <div class="ac-btw-empty">
          <div class="ac-btw-empty-ico">💬</div>
          <div>只读继承当前对话上下文，随手追问不污染主会话。关掉即销毁。</div>
        </div>
      `;
    }
    const itemsHtml = btwMessages
      .map((m) => {
        if (m.role === 'user') {
          return `
            <div class="ac-btw-msg user">
              <div class="ac-btw-bubble">${esc(m.content).replace(/\n/g, '<br/>')}</div>
            </div>
          `;
        }
        const metaParts = [
          m.roleName ? esc(m.roleName) : '',
          m.model ? `<span class="mono">${esc(shortModelName(m.model))}</span>` : '',
          m.elapsedMs ? `<span class="mono">${esc(fmtElapsed(m.elapsedMs))}</span>` : '',
        ].filter(Boolean);
        return `
          <div class="ac-btw-msg assistant ${m.error ? 'is-error' : ''}">
            <div class="ac-btw-bubble">
              ${m.error ? `<div class="ac-btw-err-txt">${esc(m.content)}</div>` : `<div class="ac-msg-text">${renderMarkdownLite(m.content || '', { roles })}</div>`}
            </div>
            <div class="ac-btw-msg-foot">
              <span class="ac-btw-msg-meta">${metaParts.join(' · ')}</span>
              ${
                m.error
                  ? ''
                  : `
                <div class="ac-btw-msg-actions">
                  <button type="button" class="ac-btw-mini-btn" data-btw-copy="${esc(m.id)}">复制</button>
                  <button type="button" class="ac-btw-mini-btn is-quote" data-btw-quote="${esc(m.id)}">↩ 引用回主会话</button>
                </div>
              `
              }
            </div>
          </div>
        `;
      })
      .join('');
    const loadingHtml = btwBusy
      ? `
        <div class="ac-btw-msg assistant is-loading">
          <div class="ac-btw-bubble">
            <span class="ac-btw-dots" aria-label="思考中"><i></i><i></i><i></i></span>
            <span class="ac-btw-loading-lbl">正在基于当前上下文快速回答…</span>
          </div>
        </div>
      `
      : '';
    return `${itemsHtml}${loadingHtml}`;
  }

  function renderBtwWidgetHtml() {
    return `
      <aside class="ac-btw-widget ${btwOpen ? 'open' : ''}" id="acBtwWidget" role="dialog" aria-label="临时旁白 /btw" aria-hidden="${btwOpen ? 'false' : 'true'}">
        <div class="ac-btw-head">
          <div class="ac-btw-head-left">
            <span class="ac-btw-title">💬 临时旁白 (/btw)</span>
            <span class="ac-btw-pill">只读上下文 · 不入主历史</span>
          </div>
          <div class="ac-btw-head-actions">
            <button type="button" class="ac-btw-head-btn" id="acBtwClearBtn" title="清空当前旁白记录">清空</button>
            <button type="button" class="ac-btw-head-btn is-close" id="acBtwCloseBtn" title="关闭并销毁旁白 (Esc)" aria-label="关闭临时旁白">✕</button>
          </div>
        </div>
        <div class="ac-btw-stream" id="acBtwStream">${renderBtwMessagesHtml()}</div>
        <div class="ac-btw-foot">
          <textarea
            id="acBtwInput"
            class="ac-btw-input"
            rows="2"
            placeholder="随手追问当前上下文…（Enter 发送，Shift+Enter 换行，Esc 关闭）"
            ${btwBusy ? 'disabled' : ''}
          >${esc(btwDraft)}</textarea>
          <button type="button" class="ac-btn primary sm ac-btw-send-btn" id="acBtwSendBtn" ${btwBusy ? 'disabled' : ''}>
            ${btwBusy ? '思考中' : '发送'}
          </button>
        </div>
      </aside>
    `;
  }

  function bindBtwStreamMessageActions(streamEl) {
    if (!streamEl) return;
    streamEl.querySelectorAll('[data-btw-copy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mid = btn.getAttribute('data-btw-copy') || '';
        const found = btwMessages.find((m) => m.id === mid);
        if (found?.content) copyTextSafe(found.content, '已复制旁白回答');
      });
    });
    streamEl.querySelectorAll('[data-btw-quote]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mid = btn.getAttribute('data-btw-quote') || '';
        const found = btwMessages.find((m) => m.id === mid);
        if (!found?.content) return;
        const cleanBody = String(found.content).trim();
        const quotedLines = cleanBody
          .split('\n')
          .slice(0, 12)
          .map((line) => `> ${line}`)
          .join('\n');
        const quoteBlock = `${quotedLines}${cleanBody.split('\n').length > 12 ? '\n> …' : ''}\n\n`;
        const comp = hostEl.querySelector('#acComposer');
        if (comp) {
          insertPlainTextAtCaret(comp, quoteBlock);
          syncRichComposerState(comp);
          focusRichComposerEnd(comp);
        } else {
          composerText = `${composerText}${quoteBlock}`;
          composerHtml = `${composerHtml}${esc(quoteBlock).replace(/\n/g, '<br/>')}`;
        }
        toast('已引用到主输入框', 'ok');
      });
    });
  }

  function syncBtwWidgetInPlace({ focusInput = false, scrollBottom = false } = {}) {
    const widget = hostEl.querySelector('#acBtwWidget');
    const triggerBtn = hostEl.querySelector('#acBtnBtw');
    if (triggerBtn) {
      triggerBtn.classList.toggle('primary', btwOpen);
      triggerBtn.classList.toggle('subtle', !btwOpen);
    }
    if (!widget) return;
    widget.classList.toggle('open', btwOpen);
    widget.setAttribute('aria-hidden', btwOpen ? 'false' : 'true');
    const streamEl = widget.querySelector('#acBtwStream');
    if (streamEl) {
      streamEl.innerHTML = renderBtwMessagesHtml();
      bindBtwStreamMessageActions(streamEl);
      if (scrollBottom) streamEl.scrollTop = streamEl.scrollHeight;
    }
    const inp = widget.querySelector('#acBtwInput');
    const sendBtn = widget.querySelector('#acBtwSendBtn');
    if (inp) {
      inp.disabled = btwBusy;
      if (inp.value !== btwDraft) inp.value = btwDraft;
      if (focusInput && btwOpen && !btwBusy) {
        requestAnimationFrame(() => inp.focus());
      }
    }
    if (sendBtn) {
      sendBtn.disabled = btwBusy;
      sendBtn.textContent = btwBusy ? '思考中' : '发送';
    }
  }

  function openBtwWidget({ initialQuestion = '' } = {}) {
    btwOpen = true;
    syncBtwWidgetInPlace({ focusInput: !initialQuestion, scrollBottom: true });
    if (String(initialQuestion || '').trim()) {
      handleSendBtwQuestion(String(initialQuestion).trim());
    }
  }

  function closeBtwWidget() {
    resetBtwState();
    syncBtwWidgetInPlace();
    hostEl.querySelector('#acComposer')?.focus();
  }

  async function handleSendBtwQuestion(rawOverride = null) {
    if (!activeRoomId || btwBusy) return;
    const inp = hostEl.querySelector('#acBtwInput');
    const question = String(rawOverride !== null ? rawOverride : inp?.value || btwDraft).trim();
    if (!question) return;
    const historySnapshot = btwMessages
      .filter((m) => !m.error && (m.role === 'user' || m.role === 'assistant'))
      .map((m) => ({ role: m.role, content: m.content }));
    btwMessages = [
      ...btwMessages,
      { id: `btw-u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, role: 'user', content: question },
    ];
    btwDraft = '';
    btwBusy = true;
    syncBtwWidgetInPlace({ scrollBottom: true });

    const curRoom = activeRoom();
    const dmRoleId = isDmRoom(curRoom) ? getDmRoleIdFromRoom(curRoom) : '';
    const dmRoleObj = dmRoleId ? roles.find((r) => r.id === dmRoleId) : null;
    const btwPageContext = {
      view: 'agent-chat',
      label: isAssistantRoom(curRoom)
        ? '主助理 · 小黑'
        : isDmRoom(curRoom)
          ? `私聊 · ${dmRoleObj?.name || curRoom?.name || dmRoleId || '角色'}`
          : isSubagentRoom(curRoom)
            ? `子代理 · ${curRoom?.name || '子代理'}`
            : `频道 · ${curRoom?.name || '协作频道'}`,
      enabled: true,
    };
    const reqRoomId = activeRoomId;

    try {
      const res = await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(reqRoomId)}/btw`, {
        question,
        history: historySnapshot,
        pageContext: btwPageContext,
        ...(dmRoleId ? { roleId: dmRoleId } : {}),
      });
      if (destroyed || !btwOpen || reqRoomId !== activeRoomId) return;
      btwMessages = [
        ...btwMessages,
        {
          id: `btw-a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'assistant',
          content: String(res?.answer || '（未返回内容）'),
          model: res?.model || '',
          roleName: res?.roleName || '',
          elapsedMs: res?.elapsedMs || 0,
          error: false,
        },
      ];
    } catch (err) {
      if (destroyed || !btwOpen || reqRoomId !== activeRoomId) return;
      btwMessages = [
        ...btwMessages,
        {
          id: `btw-e-${Date.now()}`,
          role: 'assistant',
          content: err?.message || '临时旁白请求失败',
          error: true,
        },
      ];
    } finally {
      if (!destroyed && reqRoomId === activeRoomId) {
        btwBusy = false;
        syncBtwWidgetInPlace({ focusInput: btwOpen, scrollBottom: true });
      }
    }
  }

  function bindBtwWidgetEvents() {
    const widget = hostEl.querySelector('#acBtwWidget');
    if (!widget) return;
    bindBtwStreamMessageActions(widget.querySelector('#acBtwStream'));
    widget.querySelector('#acBtwClearBtn')?.addEventListener('click', () => {
      btwMessages = [];
      syncBtwWidgetInPlace({ focusInput: true });
    });
    widget.querySelector('#acBtwCloseBtn')?.addEventListener('click', () => {
      closeBtwWidget();
    });
    const inp = widget.querySelector('#acBtwInput');
    if (inp) {
      inp.addEventListener('input', (e) => {
        btwDraft = e.target.value;
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeBtwWidget();
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          if (e.isComposing || e.keyCode === 229 || isImeComposing) return;
          e.preventDefault();
          handleSendBtwQuestion();
        }
      });
    }
    widget.querySelector('#acBtwSendBtn')?.addEventListener('click', () => {
      handleSendBtwQuestion();
    });
  }

  function openCustomSkillsModal() {
    skillMenuOpen = false;
    hostEl.querySelector('#acSkillPop')?.classList.remove('open');

    const renderModalContent = () => `
      <div class="ac-cskill-modal">
        <div class="ac-cskill-note">
          内置 PVE / 反代 / WAF / 随手记等能力 AI 会根据对话语义自动调用；这里用于沉淀你个人高频复用的专属 <code>/指令</code> Prompt 模板。
        </div>

        <div class="ac-cskill-list" id="acCskillList">
          ${
            customSkills.length
              ? customSkills
                  .map(
                    (sk) => `
                <div class="ac-cskill-item">
                  <div style="min-width:0;flex:1;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <span class="ac-pill indigo mono">${esc(sk.command)}</span>
                      <strong style="font-size:12.5px;">${esc(sk.title)}</strong>
                    </div>
                    <div class="ac-cskill-prompt">${esc(sk.prompt || '（未附加 Prompt 模板）')}</div>
                  </div>
                  <button type="button" class="ac-btn danger sm" data-del-custom-skill="${esc(sk.id)}">删除</button>
                </div>
              `
                  )
                  .join('')
              : `<div class="ac-cskill-empty">暂未添加自定义技能，请在下方创建一个专属 <code>/指令</code></div>`
          }
        </div>

        <form id="acAddCustomSkillForm" class="ac-cskill-form" autocomplete="off">
          <div class="ac-form-grid">
            <div>
              <label class="ac-field-label" for="acCsCmd">指令名 *</label>
              <input class="ac-input mono" id="acCsCmd" required maxlength="24" placeholder="例如：/周报 或 /故障复盘" />
            </div>
            <div>
              <label class="ac-field-label" for="acCsTitle">简短标题 *</label>
              <input class="ac-input" id="acCsTitle" required maxlength="32" placeholder="例如：生成基础设施周报" />
            </div>
          </div>
          <div>
            <label class="ac-field-label" for="acCsPrompt">对应 Prompt 模板 *</label>
            <textarea class="ac-input" id="acCsPrompt" rows="3" required maxlength="1200" style="height:auto;padding:8px 10px;" placeholder="描述使用该 /指令 时希望 AI 遵循的格式、步骤或重点…"></textarea>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="ac-btn subtle sm" id="acCsCloseBtn">关闭</button>
            <button type="submit" class="ac-btn primary sm">保存自定义技能</button>
          </div>
        </form>
      </div>
    `;

    openModal({
      title: '✦ 自定义技能指令管理',
      width: 540,
      contentHtml: renderModalContent(),
      onMount(modalBody, { close }) {
        const rebindModal = () => {
          modalBody.querySelector('#acCsCloseBtn')?.addEventListener('click', () => close());
          modalBody.querySelectorAll('[data-del-custom-skill]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const delId = btn.getAttribute('data-del-custom-skill') || '';
              customSkills = saveCustomSkills(customSkills.filter((x) => x.id !== delId));
              skillCandidates = [...customSkills];
              toast('已删除自定义技能', 'info');
              modalBody.innerHTML = renderModalContent();
              rebindModal();
              render({ preserveFocus: false });
            });
          });
          modalBody.querySelector('#acAddCustomSkillForm')?.addEventListener('submit', (e) => {
            e.preventDefault();
            const rawCmd = modalBody.querySelector('#acCsCmd')?.value.trim() || '';
            const rawTitle = modalBody.querySelector('#acCsTitle')?.value.trim() || '';
            const rawPrompt = modalBody.querySelector('#acCsPrompt')?.value.trim() || '';
            const entry = normalizeCustomSkillEntry({
              id: `cskill-${Date.now()}`,
              command: rawCmd,
              title: rawTitle,
              prompt: rawPrompt,
            });
            if (!entry) {
              toast('请输入有效的 /指令名（例如 /周报）', 'warn');
              return;
            }
            const nextList = [
              ...customSkills.filter((x) => x.command.toLowerCase() !== entry.command.toLowerCase()),
              entry,
            ];
            customSkills = saveCustomSkills(nextList);
            skillCandidates = [...customSkills];
            toast(`已保存自定义技能 ${entry.command}`, 'ok');
            modalBody.innerHTML = renderModalContent();
            rebindModal();
            render({ preserveFocus: false });
          });
        };
        rebindModal();
      },
    });
  }

  async function handleCompactContext(roleId = '') {
    if (!activeRoomId || compactingKey) return;
    compactingKey = roleId || 'all';
    render({ preserveFocus: true });
    try {
      const payload = roleId ? { roleId } : {};
      const res = await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(activeRoomId)}/compact`, payload);
      if (destroyed) return;
      if (res?.contextStats) {
        contextStats = res.contextStats;
      }
      const saved = Number(res?.savedTokens || Math.max(0, Number(res?.beforeTokens || 0) - Number(res?.afterTokens || 0)));
      const roleName = roleId ? roleMap().get(roleId)?.name || roleId : '';
      toast(
        saved > 0
          ? `🗜️ 已压缩${roleName ? `「${roleName}」` : '全部角色'}上下文，释放 ~${fmtTokens(saved)} tok`
          : `✓ ${roleName ? `「${roleName}」` : '当前频道'}上下文已处于精简状态`,
        'ok'
      );
      await fetchRoomMessages({ silent: true, scrollBottom: false });
    } catch (err) {
      if (!destroyed) toast(err?.message || '上下文压缩失败', 'danger');
    } finally {
      compactingKey = '';
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function handleStartDm(roleId) {
    if (!roleId || startingDmRoleId) return;
    startingDmRoleId = roleId;
    try {
      const res = await apiPost('/api/agent-chat/dm', { roleId });
      if (destroyed) return;
      const dmRoom = res?.room ? normalizeRoomContract(res.room) : null;
      if (!dmRoom || !dmRoom.id) {
        toast('创建 1v1 私聊失败：未返回会话信息', 'danger');
        return;
      }
      const idx = rooms.findIndex((r) => r.id === dmRoom.id);
      if (idx >= 0) rooms[idx] = { ...rooms[idx], ...dmRoom, archived: false };
      else rooms = [...rooms, dmRoom];
      broadcastChannelsSync('agent-chat');

      const isMainChief = roleId === 'chief' || isAssistantRoom(dmRoom) || dmRoom.id === ASSISTANT_ROOM_ID;
      const rName = roleMap().get(roleId)?.name || dmRoom.name || roleId;
      toast(isMainChief ? '已打开主助理 · 小黑' : `已打开与「${rName}」的 1v1 私聊`, 'ok');

      if (pageMode === 'chat') {
        await selectChannelInPlace(dmRoom.id, { focusComposer: true });
      } else if (typeof ctx?.navigate === 'function') {
        ctx.navigate('agent-chat', { roomId: dmRoom.id, focusComposer: true });
      }
    } catch (err) {
      if (!destroyed) toast(err?.message || '发起 1v1 私聊失败', 'danger');
    } finally {
      startingDmRoleId = '';
    }
  }

  async function handleSend() {
    const composerEl = hostEl.querySelector('#acComposer');
    const serialized = serializeRichComposer(composerEl);
    const rawText = serialized.text;
    const explicitRoleIds = serialized.explicitRoleIds;
    const activeSkillObjs = serialized.matchedSkills;
    const attachmentIds = serialized.attachmentIds || [];
    if ((!rawText && activeSkillObjs.length === 0 && attachmentIds.length === 0) || sending || !activeRoomId) return;

    // Leading slash command execution & typo guard (before sending to main AI stream)
    if (rawText.startsWith('/') && attachmentIds.length === 0) {
      const slashMatch = rawText.match(/^\/([a-zA-Z0-9_\u4e00-\u9fa5-]+)(?:\s+([\s\S]*))?$/);
      if (slashMatch) {
        const cmdWord = slashMatch[1];
        const cmdLower = cmdWord.toLowerCase();
        const cmdArgs = String(slashMatch[2] || '').trim();
        const curRmForSlash = activeRoom();
        const exactBuiltin = BUILTIN_SLASH_COMMANDS.find(
          (c) => c.command.slice(1).toLowerCase() === cmdLower
        );
        if (exactBuiltin) {
          clearComposerInPlace();
          await executeBuiltinSlashCommand(exactBuiltin.command, cmdArgs);
          return;
        }
        const matchesCustomSkill = getCommandSkills().some(
          (sk) => String(sk.command || '').toLowerCase() === `/${cmdLower}`
        );
        if (!matchesCustomSkill && cmdLower.length >= 2) {
          let bestBuiltin = null;
          let bestDist = Infinity;
          for (const c of BUILTIN_SLASH_COMMANDS) {
            if (!isBuiltinCommandAllowedInRoom(c, curRmForSlash)) continue;
            const d = editDistance(cmdLower, c.command.slice(1).toLowerCase());
            if (d <= 2 && d < bestDist) {
              bestDist = d;
              bestBuiltin = c;
            }
          }
          if (bestBuiltin) {
            toast(`未识别指令 /${cmdWord}，已为你联想 ${bestBuiltin.command}（回车执行）`, 'warn');
            skillCandidates = computeSlashCandidates(cmdLower);
            const bestIdx = skillCandidates.findIndex((x) => x.id === bestBuiltin.id);
            skillMenuIdx = bestIdx >= 0 ? bestIdx : 0;
            skillMenuOpen = true;
            const skPop = hostEl.querySelector('#acSkillPop');
            if (skPop) {
              skPop.classList.add('open');
              skPop.innerHTML = renderSkillPopoverInnerHtml();
              bindSkillPopEvents(skPop);
            }
            if (composerEl) focusRichComposerEnd(composerEl);
            return;
          }
        }
      }
    }

    const skillPromptNotes = activeSkillObjs
      .filter((sk) => sk.prompt)
      .map((sk) => `[Skill ${sk.command}（${sk.title}）：${sk.prompt}]`);
    const text = skillPromptNotes.length
      ? `${rawText}\n\n${skillPromptNotes.join('\n')}`.trim()
      : rawText;

    const prevHtml = composerEl ? composerEl.innerHTML : composerHtml;
    const prevQuotes = [...replyToMessages];
    const prevAttachments = [...composerAttachments];
    const quoteIds = replyToMessages.map((q) => q.id).filter(Boolean);

    const curRoom = activeRoom();
    const inSubagent = isSubagentRoom(curRoom);
    if (inSubagent && curRoom?.subagentSource === 'acp_observed') {
      toast('底层 ACP 观测子代理暂不支持直接追问，请点击【转原生子代理继续】', 'warn');
      return;
    }
    if (inSubagent && curRoom?.subagentState === 'running') {
      toast(`「${curRoom.name || '子代理'}」正在运行中，请等待本轮完成或先点击停止`, 'warn');
      return;
    }
    sending = true;
    mentionOpen = false;
    skillMenuOpen = false;
    const inAssistant = !inSubagent && (isAssistantRoom(curRoom) || activeRoomId === ASSISTANT_ROOM_ID);
    const inDm = !inSubagent && isDmRoom(curRoom);
    const effectiveTeamEgm = !inSubagent && !inAssistant && !inDm && Boolean(teamEgmMode);

    // If sending in an archived session, reactivate it immediately
    if (curRoom?.archived) {
      patchChannelRoom(activeRoomId, { archived: false })
        .then((unarchRoom) => {
          if (!destroyed && unarchRoom) {
            const idx = rooms.findIndex((r) => r.id === unarchRoom.id);
            if (idx >= 0) rooms[idx] = { ...rooms[idx], ...unarchRoom, archived: false };
            broadcastChannelsSync('agent-chat');
            hostEl.querySelector('#acArchivedBanner')?.remove();
            hostEl.querySelector('#acBtnSessionSwitch .ac-sess-arch-pill')?.remove();
            const archBtn = hostEl.querySelector('#acBtnArchiveSession');
            if (archBtn) {
              archBtn.innerHTML = '<span>📦 归档</span>';
              archBtn.title = '归档当前会话并移入归档箱';
            }
          }
        })
        .catch(() => {});
    }

    // Clear composer & update send button state in-place (ZERO full-page render flicker!)
    composerText = '';
    composerHtml = '';
    composerAttachments = [];
    replyToMessages = [];
    if (composerEl) composerEl.innerHTML = '';
    hostEl.querySelector('#acMentionPop')?.classList.remove('open');
    hostEl.querySelector('#acSkillPop')?.classList.remove('open');
    syncComposerAttachTrayInPlace();
    syncComposerQuoteBarInPlace();
    syncComposerUiInPlace();

    try {
      const payload = inAssistant
        ? {
            content: text,
            replyToMsgId: quoteIds[0] || null,
            replyToMessageId: quoteIds[0] || '',
            ...(quoteIds.length ? { replyToMessageIds: quoteIds } : {}),
            pageContext: {
              view: 'agent-chat',
              label: '主助理 · 小黑',
              enabled: true,
            },
            ...(explicitRoleIds.length ? { explicitRoleIds } : {}),
            ...(activeSkillObjs.length ? { skills: activeSkillObjs.map((sk) => sk.command) } : {}),
            ...(attachmentIds.length ? { attachmentIds } : {}),
            inFlightPolicy: 'auto',
          }
        : {
            content: text,
            replyToMsgId: quoteIds[0] || null,
            replyToMessageId: quoteIds[0] || '',
            ...(quoteIds.length ? { replyToMessageIds: quoteIds } : {}),
            teamMode: inDm ? false : effectiveTeamEgm,
            autoEgmReview: inDm ? false : effectiveTeamEgm || Boolean(curRoom?.autoEgmReview),
            ...(explicitRoleIds.length ? { explicitRoleIds } : {}),
            ...(activeSkillObjs.length ? { skills: activeSkillObjs.map((sk) => sk.command) } : {}),
            ...(attachmentIds.length ? { attachmentIds } : {}),
            inFlightPolicy: 'auto',
            forceNewSubagent: false,
          };
      const res = await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(activeRoomId)}/messages`, payload);
      if (res?.room && res.room.id) {
        const normUpdatedRoom = normalizeRoomContract(res.room);
        if (normUpdatedRoom) {
          if (isSubagentRoom(normUpdatedRoom)) {
            upsertSubagentRoom(normUpdatedRoom);
            refreshSessionRailDom();
          } else {
            const rIdx = rooms.findIndex((r) => r.id === normUpdatedRoom.id);
            if (rIdx >= 0) rooms[rIdx] = { ...rooms[rIdx], ...normUpdatedRoom };
            else rooms = [...rooms, normUpdatedRoom];
            broadcastChannelsSync('agent-chat');
          }
        }
      } else if (inSubagent && curRoom) {
        upsertSubagentRoom({ ...curRoom, subagentState: 'running', runningCount: 1 });
        refreshSessionRailDom();
      }
      if (Array.isArray(res?.autoJoinedRoleIds) && res.autoJoinedRoleIds.length > 0) {
        const rm = roleMap();
        const joinedNames = res.autoJoinedRoleIds
          .map((rid) => rm.get(rid)?.name || rid)
          .filter(Boolean)
          .join('、');
        if (joinedNames) {
          toast(`已动态拉入「${joinedNames}」加入本频道`, 'ok');
        }
      }
      const spawnedMsg = (Array.isArray(res?.agentMessages) ? res.agentMessages : []).find(
        (am) => am?.spawnedChannel?.roomId
      );
      if (spawnedMsg?.spawnedChannel) {
        syncRoomsFromSpawnedMessages([spawnedMsg]);
        toast(`✦ 已自动拉起多角色协同频道 #${spawnedMsg.spawnedChannel.name || '协同频道'}`, 'ok');
      } else if (res?.inFlightAction === 'interrupt_merge') {
        toast('已打断原思考中的任务，并合并补充上下文重新派发', 'info');
      } else if (res?.inFlightAction === 'guide') {
        toast('已将补充上下文注入运行中任务（未打断已执行进度）', 'info');
      } else if (res?.inFlightAction === 'parallel') {
        toast('已为同一角色新开独立并发子代理', 'info');
      }
      if (inAssistant) {
        window.dispatchEvent(
          new CustomEvent('homenet:assistant-messages-updated', { detail: { source: 'agent-chat' } })
        );
      }
      await fetchRoomMessages({ silent: false, scrollBottom: true, markRead: true });
      schedulePoll();
    } catch (err) {
      composerText = rawText;
      composerHtml = prevHtml;
      composerAttachments = prevAttachments;
      replyToMessages = prevQuotes;
      if (composerEl) composerEl.innerHTML = prevHtml;
      syncComposerAttachTrayInPlace();
      syncComposerQuoteBarInPlace();
      toast(err?.message || '发送消息失败', 'danger');
    } finally {
      sending = false;
      syncComposerUiInPlace();
    }
  }

  async function handleToggleRoomMember(roleId, action = 'add') {
    const curRoom = activeRoom();
    if (!curRoom || isAssistantRoom(curRoom) || isDmRoom(curRoom) || !roleId || roomMemberMutating) return;
    const rObj = roles.find((r) => r.id === roleId) || { id: roleId, name: roleId };
    if (action === 'remove' && (roleId === 'chief' || rObj?.isSteward)) {
      toast('群管家为频道必需角色，不可移出', 'warn');
      return;
    }
    const existingIds = Array.isArray(curRoom.memberRoleIds) && curRoom.memberRoleIds.length
      ? curRoom.memberRoleIds
      : Array.isArray(curRoom.members) && curRoom.members.length
        ? curRoom.members
        : roles.filter((r) => r.enabled !== false).map((r) => r.id);
    const idSet = new Set(existingIds.filter(Boolean));
    if (action === 'remove') {
      idSet.delete(roleId);
    } else {
      idSet.add(roleId);
    }
    if (!idSet.has('chief') && roles.some((r) => r.id === 'chief')) {
      idSet.add('chief');
    }
    const nextIds = Array.from(idSet);
    roomMemberMutating = true;
    try {
      const updated = await patchChannelRoom(curRoom.id, { memberRoleIds: nextIds });
      if (destroyed) return;
      const idx = rooms.findIndex((r) => r.id === curRoom.id);
      if (idx >= 0) {
        rooms[idx] = normalizeRoomContract({
          ...rooms[idx],
          ...(updated || {}),
          memberRoleIds: updated?.memberRoleIds || nextIds,
          members: updated?.members || updated?.memberRoleIds || nextIds,
        });
      }
      if (action === 'remove' && inspectRoleId === roleId) {
        inspectRoleId = '';
      }
      broadcastChannelsSync('agent-chat');
      toast(
        action === 'remove'
          ? `已将「${rObj.name || roleId}」移出本频道`
          : `已拉入「${rObj.name || roleId}」加入本频道`,
        'ok'
      );
      render({ preserveFocus: true });
      fetchRoomMessages({ silent: true, scrollBottom: false });
    } catch (err) {
      if (!destroyed) toast(err?.message || (action === 'remove' ? '移出角色失败' : '拉入角色失败'), 'danger');
    } finally {
      roomMemberMutating = false;
    }
  }

  async function handleRetryMessage(msgId, triggerBtn = null) {
    if (!activeRoomId || !msgId) return;
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.classList.add('is-busy');
    }
    try {
      await apiPost(
        `/api/agent-chat/rooms/${encodeURIComponent(activeRoomId)}/messages/${encodeURIComponent(msgId)}/retry`,
        {}
      );
      if (destroyed) return;
      toast('已按当前模型重新发起回答', 'ok');
      await fetchRoomMessages({ silent: true, scrollBottom: true });
      schedulePoll();
    } catch (err) {
      if (!destroyed) {
        if (triggerBtn) {
          triggerBtn.disabled = false;
          triggerBtn.classList.remove('is-busy');
        }
        toast(err?.message || '重新发起回答失败', 'danger');
      }
    }
  }

  async function handleForkMessage(msgId, triggerBtn = null) {
    if (!activeRoomId || !msgId) return;
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.classList.add('is-busy');
    }
    try {
      const res = await apiPost(
        `/api/agent-chat/rooms/${encodeURIComponent(activeRoomId)}/messages/${encodeURIComponent(msgId)}/fork`,
        {}
      );
      if (destroyed) return;
      const forkedRoom = res?.room;
      const msgCount = Number(res?.forkedMessageCount || 0);
      if (forkedRoom?.id) {
        rooms = normalizeRoomsList([forkedRoom, ...rooms.filter((r) => r.id !== forkedRoom.id)]);
        await selectChannelInPlace(forkedRoom.id, { focusComposer: true, roomObj: forkedRoom });
        fetchSessionsForCurrentGroup({ silent: true });
        toast(`已从此消息分叉新会话（保留 ${msgCount} 条上下文）`, 'ok');
      } else {
        toast('已分叉新会话', 'ok');
      }
    } catch (err) {
      if (!destroyed) {
        toast(err?.message || '分叉会话失败', 'danger');
      }
    } finally {
      if (!destroyed && triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.classList.remove('is-busy');
      }
    }
  }

  function flashCopyIconFeedback(btn) {
    if (!btn || !btn.classList.contains('ac-act-icon-btn')) return;
    const origHtml = btn.dataset.origHtml || btn.innerHTML;
    btn.dataset.origHtml = origHtml;
    btn.innerHTML = AC_ICONS.check;
    btn.classList.add('is-copied');
    clearTimeout(Number(btn.dataset.copyTimer || 0));
    const t = setTimeout(() => {
      if (btn.isConnected) {
        btn.innerHTML = origHtml;
        btn.classList.remove('is-copied');
      }
    }, 1500);
    btn.dataset.copyTimer = String(t);
  }

  async function handleUndoDivider(msgId) {
    if (!activeRoomId || !msgId) return;
    try {
      await apiDelete(
        `/api/agent-chat/rooms/${encodeURIComponent(activeRoomId)}/divider/${encodeURIComponent(msgId)}`
      );
      toast('已撤销本次自动分割，上下文已重新合并', 'info');
      await fetchRoomMessages({ silent: true, scrollBottom: false });
    } catch (err) {
      toast(err?.message || '撤销分割线失败', 'danger');
    }
  }

  async function handleApprove(msgId, decision, scope, digest = '') {
    if (!msgId) return;
    try {
      const targetMsg = messages.find((x) => x.id === msgId);
      const effectiveDigest = digest || targetMsg?.approval?.digest || '';
      await apiPost(`/api/agent-chat/messages/${encodeURIComponent(msgId)}/approve`, {
        decision,
        scope: scope || 'once',
        ...(effectiveDigest ? { digest: effectiveDigest } : {}),
      });
      toast(decision === 'approve' ? '已批准执行并记录审计日志' : '已拒绝该操作', 'info');
      await fetchRoomMessages({ silent: true, scrollBottom: false });
      schedulePoll();
    } catch (err) {
      toast(err?.message || '审批提交失败', 'danger');
    }
  }

  async function handleCancelSubagent(msgId) {
    const cleanId = String(msgId || '').trim();
    if (!cleanId || cleanId === 'undefined') return;
    try {
      await apiPost(`/api/agent-chat/messages/${encodeURIComponent(cleanId)}/cancel`, {});
      toast('已发送中止指令', 'info');
      await fetchRoomMessages({ silent: true, scrollBottom: false });
    } catch (err) {
      toast(err?.message || '中止失败', 'danger');
    }
  }

  async function handleExportNote(artifactId) {
    try {
      await apiPost(`/api/agent-chat/artifacts/${encodeURIComponent(artifactId)}/export-note`, {});
      toast('已转存至「个人空间 → 随手记」', 'ok');
      await fetchRoomMessages({ silent: true, scrollBottom: false });
    } catch (err) {
      toast(err?.message || '转存随手记失败', 'danger');
    }
  }

  async function fetchUsage({ days = usageDays, silent = false } = {}) {
    usageDays = [7, 30, 90].includes(Number(days)) ? Number(days) : 7;
    if (!silent) {
      usageLoading = true;
      usageError = '';
      render();
    }
    try {
      const data = await apiGet(`/api/agent-chat/usage?days=${usageDays}`);
      if (destroyed) return;
      usageData = data;
      if (data.config) config = data.config;
      if (data.routingStatus && typeof data.routingStatus === 'object') {
        routingStatus = data.routingStatus;
      }
      if (Array.isArray(data.roles)) roles = data.roles;
      if (Array.isArray(data.catalog)) models = data.catalog;
      usageLoading = false;
      loading = false;
      usageError = '';
      syncGlobalAiSummary();
      render();
    } catch (err) {
      if (destroyed) return;
      usageLoading = false;
      loading = false;
      usageError = err?.message || '加载模型与额度统计失败';
      render();
    }
  }

  async function handleProbeGateway() {
    if (gatewayProbing) return;
    gatewayProbing = true;
    render({ preserveFocus: true });
    try {
      const res = await apiPost('/api/agent-chat/usage/probe-gateway', {});
      if (destroyed) return;
      gatewayProbe = res;
      if (res.ok) {
        toast(`模型网关可达（${res.latencyMs}ms${res.modelCount ? ` · ${res.modelCount} 个模型` : ''}）`, 'ok');
      } else {
        toast(res.error || '模型网关探测失败', 'warn');
      }
      if (pageMode === 'usage') {
        await fetchUsage({ days: usageDays, silent: true });
      } else {
        await fetchBootstrap({ silent: true });
      }
    } catch (err) {
      if (!destroyed) toast(err?.message || '模型网关探测失败', 'danger');
    } finally {
      gatewayProbing = false;
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function handleRefreshGeminiQuota() {
    if (geminiRefreshing) return;
    geminiRefreshing = true;
    render();
    try {
      const res = await apiPost('/api/agent-chat/usage/refresh-gemini-quota', {});
      if (destroyed) return;
      if (res.cooldownBlocked) {
        toast(`防风控冷却中，请 ${res.cooldownRemainingSec} 秒后再刷新`, 'warn');
      } else if (res.ok) {
        toast('已刷新 Gemini 官方实时额度', 'ok');
      } else {
        toast(res.quota?.reason || '当前主机暂无法查询 agy 官方额度', 'info');
      }
      await fetchUsage({ days: usageDays, silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '刷新官方额度失败', 'danger');
    } finally {
      geminiRefreshing = false;
      if (!destroyed) render();
    }
  }

  async function handleSetModelBinding({ model, roleId = '' }) {
    try {
      const res = await apiPost('/api/agent-chat/usage/set-default-model', {
        model,
        ...(roleId ? { roleId } : {}),
      });
      if (destroyed) return;
      if (res.config) config = res.config;
      if (Array.isArray(res.roles)) roles = res.roles;
      if (roleId) {
        const target = roles.find((r) => r.id === roleId);
        toast(`已将「${target?.name || roleId}」绑定为 ${model}`, 'ok');
      } else {
        toast(`已将默认模型设为 ${model}（切回聊天室立即生效）`, 'ok');
      }
      await fetchUsage({ days: usageDays, silent: true });
    } catch (err) {
      toast(err?.message || '更新模型绑定失败', 'danger');
    }
  }

  async function handleResumeQuotaTask(tid) {
    if (!tid) return;
    try {
      await apiPost(`/api/agent-chat/usage/resume-quota/${encodeURIComponent(tid)}`, {});
      toast('已提交恢复额度受限任务', 'ok');
      await fetchUsage({ days: usageDays, silent: true });
    } catch (err) {
      toast(err?.message || '恢复任务失败', 'danger');
    }
  }

  async function handleSwitchMessageModel(msgId, { model = '', thoughtLevel = '' }) {
    if (!msgId || (!model && !thoughtLevel)) return;
    try {
      await apiPost(`/api/agent-chat/messages/${encodeURIComponent(msgId)}/switch-model`, {
        ...(model ? { model } : {}),
        ...(thoughtLevel ? { thoughtLevel } : {}),
      });
      toast(`已动态切换${model ? `模型 ${shortModelName(model)}` : ''}${thoughtLevel ? ` · 思考强度 ${thoughtLevel}` : ''}`, 'ok');
      await fetchRoomMessages({ silent: true, scrollBottom: false });
    } catch (err) {
      toast(err?.message || '动态切换模型失败', 'danger');
    }
  }

  function resetGwForm() {
    gwFormMode = '';
    gwFormEditingId = '';
    gwFormAdvancedOpen = false;
    gwFormAdvancedTouched = false;
    gwFormDraft = {
      modelName: '',
      providerModel: '',
      apiBase: '',
      apiKey: '',
      customLlmProvider: '',
      rpm: '',
      tpm: '',
      timeout: '',
      baseModel: '',
    };
  }

  function syncGwDraftFromDom() {
    const fieldMap = [
      ['modelName', '#acGwModelName'],
      ['providerModel', '#acGwProviderModel'],
      ['apiBase', '#acGwApiBase'],
      ['apiKey', '#acGwApiKey'],
      ['customLlmProvider', '#acGwCustomProvider'],
      ['rpm', '#acGwRpm'],
      ['tpm', '#acGwTpm'],
      ['timeout', '#acGwTimeout'],
      ['baseModel', '#acGwBaseModel'],
    ];
    for (const [key, sel] of fieldMap) {
      const el = hostEl.querySelector(sel);
      if (el) gwFormDraft[key] = el.value;
    }
  }

  async function handleSyncGatewayModels({ showToast = true } = {}) {
    if (gwSyncing) return;
    gwSyncing = true;
    render();
    try {
      const res = await apiGet('/api/agent-chat/gateway-models?refresh=1');
      if (destroyed) return;
      if (usageData) usageData.gatewayModels = res;
      if (res.synced) {
        if (showToast) toast(`已从模型网关同步 ${res.models?.length || 0} 个模型`, 'ok');
      } else if (!res.configured) {
        if (showToast) toast('请先配置模型网关管理密钥（LiteLLM Master Key）', 'warn');
      } else {
        if (showToast) toast(res.error || '同步模型网关失败', 'danger');
      }
      await fetchUsage({ days: usageDays, silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '同步模型网关失败', 'danger');
    } finally {
      gwSyncing = false;
      if (!destroyed) render();
    }
  }

  async function handleInlineSaveGatewayKey() {
    const gwUrl = (hostEl.querySelector('#acGwUrlInput') || hostEl.querySelector('#acInlineGwUrl'))?.value.trim() || '';
    const gwKey = (hostEl.querySelector('#acGwKeyInput') || hostEl.querySelector('#acInlineGwKey'))?.value.trim() || '';
    const hasExistingKey = Boolean(usageData?.hasModelGatewayKey ?? config?.hasModelGatewayKey);
    if (!gwKey && !hasExistingKey) {
      toast('请输入 LiteLLM Master Key', 'warn');
      return;
    }
    gwSyncing = true;
    render();
    try {
      const payload = {};
      if (gwKey) payload.modelGatewayKey = gwKey;
      if (gwUrl) payload.modelGatewayUrl = gwUrl;
      const cfgRes = await apiPut('/api/agent-chat/config', payload);
      if (cfgRes?.config) config = cfgRes.config;
      const syncRes = await apiGet('/api/agent-chat/gateway-models?refresh=1');
      if (destroyed) return;
      if (usageData) usageData.gatewayModels = syncRes;
      gwKeyEditOpen = false;
      if (syncRes.synced) {
        toast(`网关配置已保存并同步 ${syncRes.models?.length || 0} 个模型`, 'ok');
      } else {
        toast(syncRes.error || '配置已保存，但网关同步未成功', 'warn');
      }
      await fetchUsage({ days: usageDays, silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '保存网关配置失败', 'danger');
    } finally {
      gwSyncing = false;
      if (!destroyed) render();
    }
  }

  async function handleSubmitGwModelForm() {
    if (gwFormBusy) return;
    syncGwDraftFromDom();

    const modelName = String(gwFormDraft.modelName ?? '').trim();
    const providerModel = String(gwFormDraft.providerModel ?? '').trim();
    const apiBase = String(gwFormDraft.apiBase ?? '').trim();
    const apiKey = String(gwFormDraft.apiKey ?? '').trim();
    const customLlmProvider = String(gwFormDraft.customLlmProvider ?? '').trim();
    const rpm = String(gwFormDraft.rpm ?? '').trim();
    const tpm = String(gwFormDraft.tpm ?? '').trim();
    const timeout = String(gwFormDraft.timeout ?? '').trim();
    const baseModel = String(gwFormDraft.baseModel ?? '').trim();

    if (!modelName || !providerModel) {
      toast('模型别名与上游模型标识为必填项', 'warn');
      return;
    }

    const isEdit = gwFormMode === 'edit' && Boolean(gwFormEditingId);
    const includeAdvanced = !isEdit || gwFormAdvancedOpen || gwFormAdvancedTouched;

    const payload = {
      modelName,
      providerModel,
      ...(apiBase || isEdit ? { apiBase } : {}),
      ...(apiKey ? { apiKey } : {}),
    };

    if (includeAdvanced) {
      if (customLlmProvider || isEdit) payload.customLlmProvider = customLlmProvider;
      if (rpm !== '') payload.rpm = Number(rpm);
      else if (isEdit) payload.rpm = null;
      if (tpm !== '') payload.tpm = Number(tpm);
      else if (isEdit) payload.tpm = null;
      if (timeout !== '') payload.timeout = Number(timeout);
      else if (isEdit) payload.timeout = null;
      if (baseModel || isEdit) payload.baseModel = baseModel;
    }

    gwFormBusy = true;
    render();
    try {
      let res;
      if (isEdit) {
        res = await apiPatch(`/api/agent-chat/gateway-models/${encodeURIComponent(gwFormEditingId)}`, payload);
        toast(`已更新网关模型「${modelName}」并同步聊天室`, 'ok');
      } else {
        res = await apiPost('/api/agent-chat/gateway-models', payload);
        toast(`已新增网关模型「${modelName}」并同步聊天室`, 'ok');
      }
      if (destroyed) return;
      if (Array.isArray(res?.catalog)) models = res.catalog;
      resetGwForm();
      await fetchUsage({ days: usageDays, silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '提交网关模型失败', 'danger');
    } finally {
      gwFormBusy = false;
      if (!destroyed) render();
    }
  }

  async function handleToggleGwModelBlock(modelId, nextBlocked) {
    if (!modelId) return;
    try {
      const res = await apiPost(`/api/agent-chat/gateway-models/${encodeURIComponent(modelId)}/block`, {
        blocked: Boolean(nextBlocked),
      });
      if (destroyed) return;
      if (Array.isArray(res?.catalog)) models = res.catalog;
      if (res?.config) config = res.config;
      if (Array.isArray(res?.roles)) roles = res.roles;
      toast(nextBlocked ? '已在网关停用该模型并同步' : '已在网关重新启用该模型并同步', 'ok');
      await fetchUsage({ days: usageDays, silent: true });
    } catch (err) {
      toast(err?.message || '切换模型启停状态失败', 'danger');
    }
  }

  async function handleDeleteGwModel(modelId) {
    if (!modelId) return;
    try {
      const res = await apiDelete(`/api/agent-chat/gateway-models/${encodeURIComponent(modelId)}`);
      if (destroyed) return;
      gwConfirmDeleteId = '';
      if (Array.isArray(res?.catalog)) models = res.catalog;
      if (res?.config) config = res.config;
      if (Array.isArray(res?.roles)) roles = res.roles;
      toast('已从 LiteLLM 网关删除该模型并同步', 'ok');
      await fetchUsage({ days: usageDays, silent: true });
    } catch (err) {
      toast(err?.message || '删除网关模型失败', 'danger');
    }
  }

  // ===========================================================================
  // Tab 2: ⏰ 定时任务 API & State Actions
  // ===========================================================================

  function resetSchedForm() {
    schedFormMode = '';
    schedFormEditingId = '';
    schedOriginalEngine = '';
    schedFormDraft = createDefaultSchedDraft();
  }

  function syncSchedDraftFromDom(scopeRoot = null) {
    const formEl = (scopeRoot || document).querySelector('#acSchedForm');
    if (!formEl) return;
    const textMap = [
      ['name', '#acSchedName'],
      ['goal', '#acSchedGoal'],
      ['cronExpr', '#acSchedCron'],
      ['intervalMinutes', '#acSchedInterval'],
      ['time', '#acSchedTime'],
      ['date', '#acSchedDate'],
      ['weekday', '#acSchedWeekday'],
      ['targetType', '#acSchedTargetType'],
      ['roomId', '#acSchedRoomId'],
      ['roleId', '#acSchedRoleId'],
      ['kind', '#acSchedKind'],
      ['model', '#acSchedModel'],
      ['effort', '#acSchedEffort'],
    ];
    for (const [k, sel] of textMap) {
      const el = formEl.querySelector(sel);
      if (el) schedFormDraft[k] = el.value;
    }
    const typeEl = formEl.querySelector('#acSchedType');
    if (typeEl) {
      if (schedFormDraft.engine === 'dsh') {
        schedFormDraft.freq = typeEl.value;
      } else {
        schedFormDraft.scheduleType = typeEl.value;
      }
    }
    const enEl = formEl.querySelector('#acSchedEnabled');
    if (enEl) schedFormDraft.enabled = Boolean(enEl.checked);
  }

  async function fetchSchedules({ silent = false } = {}) {
    if (!silent) {
      schedulesLoading = true;
      schedulesError = '';
      render({ preserveFocus: true });
    }
    try {
      const data = await apiGet('/api/agent-chat/schedules');
      if (destroyed) return;
      schedulesData = {
        items: Array.isArray(data?.items) ? data.items : [],
        dshSynced: Boolean(data?.dshSynced),
        dshError: String(data?.dshError || ''),
        summary: data?.summary || {
          total: Array.isArray(data?.items) ? data.items.length : 0,
          enabledCount: (data?.items || []).filter((x) => x.enabled).length,
          dshCount: (data?.items || []).filter((x) => x.engine === 'dsh').length,
          localCount: (data?.items || []).filter((x) => x.engine !== 'dsh').length,
        },
      };
      schedulesLoading = false;
      loading = false;
      schedulesError = '';
      syncGlobalAiSummary();
      render({ preserveFocus: true });
    } catch (err) {
      if (destroyed) return;
      schedulesLoading = false;
      loading = false;
      schedulesError = err?.message || '加载定时任务列表失败';
      render({ preserveFocus: true });
    }
  }

  async function handleSubmitScheduleForm() {
    if (schedFormBusy) return;
    syncSchedDraftFromDom();

    const engine = schedFormDraft.engine === 'dsh' ? 'dsh' : 'local';
    const name = String(schedFormDraft.name || '').trim();
    const goal = String(schedFormDraft.goal || '').trim();
    if (!name || !goal) {
      toast('请填写任务名称与任务说明', 'warn');
      return;
    }

    const isEdit = schedFormMode === 'edit' && Boolean(schedFormEditingId);
    const engineSwitched = isEdit && Boolean(schedOriginalEngine) && engine !== schedOriginalEngine;
    const oldSchedId = schedFormEditingId;
    const oldSchedEngine = schedOriginalEngine;
    let payload;
    if (engine === 'dsh') {
      const freq = ['daily', 'weekdays', 'weekly', 'once'].includes(schedFormDraft.freq)
        ? schedFormDraft.freq
        : 'daily';
      const kind = ['custom', 'tasks', 'nodes'].includes(schedFormDraft.kind)
        ? schedFormDraft.kind
        : 'custom';
      const defaultDshModel =
        String(schedFormDraft.model || '').trim() ||
        config?.defaultAcpModel ||
        models.find((m) => m.available !== false)?.id ||
        'antigravity/gemini-4-neon';
      payload = {
        ...(isEdit && !engineSwitched ? { id: schedFormEditingId } : {}),
        engine: 'dsh',
        name,
        goal,
        freq,
        kind,
        time: String(schedFormDraft.time || '09:00').trim(),
        date: freq === 'once' ? String(schedFormDraft.date || tomorrowShanghaiYmd()).trim() : '',
        weekday: Number(schedFormDraft.weekday ?? 1),
        model: kind === 'custom' ? defaultDshModel : String(schedFormDraft.model || '').trim(),
        effort: String(schedFormDraft.effort || 'medium').trim(),
        enabled: Boolean(schedFormDraft.enabled),
      };
    } else {
      const scheduleType = ['cron', 'interval', 'daily', 'weekdays', 'weekly', 'once'].includes(
        schedFormDraft.scheduleType
      )
        ? schedFormDraft.scheduleType
        : 'daily';
      payload = {
        ...(isEdit && !engineSwitched ? { id: schedFormEditingId } : {}),
        engine: 'local',
        name,
        goal,
        scheduleType,
        cronExpr: String(schedFormDraft.cronExpr || '*/30 * * * *').trim(),
        intervalMinutes: Number(schedFormDraft.intervalMinutes || 30),
        time: String(schedFormDraft.time || '09:00').trim(),
        date:
          scheduleType === 'once'
            ? String(schedFormDraft.date || tomorrowShanghaiYmd()).trim()
            : String(schedFormDraft.date || '').trim(),
        weekday: Number(schedFormDraft.weekday ?? 1),
        targetType: String(schedFormDraft.targetType || 'room_message').trim(),
        roomId: String(schedFormDraft.roomId || activeRoomId || rooms[0]?.id || '').trim(),
        roleId: String(schedFormDraft.roleId || 'chief').trim(),
        model: String(schedFormDraft.model || '').trim(),
        effort: String(schedFormDraft.effort || 'medium').trim(),
        enabled: Boolean(schedFormDraft.enabled),
      };
    }

    schedFormBusy = true;
    render({ preserveFocus: false });
    try {
      await apiPost('/api/agent-chat/schedules', payload);
      if (destroyed) return;
      if (engineSwitched && oldSchedId && oldSchedEngine) {
        try {
          await apiDelete(
            `/api/agent-chat/schedules/${encodeURIComponent(oldSchedId)}?engine=${encodeURIComponent(oldSchedEngine)}`
          );
          if (!destroyed) toast(`已切换引擎并保存「${name}」`, 'ok');
        } catch (delErr) {
          if (!destroyed) {
            toast(`已在新引擎创建「${name}」，但旧引擎原任务删除失败：${delErr?.message || '请手动清理'}`, 'warn');
          }
        }
      } else {
        toast(isEdit ? `已更新定时任务「${name}」` : `已创建定时任务「${name}」`, 'ok');
      }
      resetSchedForm();
      closeModal();
      if (res?.schedules && Array.isArray(res.schedules.items)) {
        schedulesData = res.schedules;
        render();
      } else {
        await fetchSchedules({ silent: true });
      }
    } catch (err) {
      if (!destroyed) toast(err?.message || '保存定时任务失败', 'danger');
    } finally {
      schedFormBusy = false;
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function handleToggleSchedule(id, engine, nextEnabled) {
    if (!id) return;
    try {
      await apiPost(`/api/agent-chat/schedules/${encodeURIComponent(id)}/toggle`, {
        engine: engine || 'local',
        enabled: Boolean(nextEnabled),
      });
      toast(nextEnabled ? '已启用该定时任务' : '已暂停该定时任务', 'ok');
      await fetchSchedules({ silent: true });
    } catch (err) {
      toast(err?.message || '切换定时任务状态失败', 'danger');
    }
  }

  async function handleRunScheduleNow(id, engine) {
    if (!id || schedRunningKey) return;
    const key = `${engine || 'local'}:${id}`;
    schedRunningKey = key;
    render({ preserveFocus: true });
    try {
      const res = await apiPost(`/api/agent-chat/schedules/${encodeURIComponent(id)}/run`, {
        engine: engine || 'local',
      });
      if (destroyed) return;
      const runRoomId = res?.run?.roomId || '';
      toast(
        runRoomId
          ? '已立即触发执行，消息已自动投递至目标聊天室'
          : '已立即触发定时任务执行',
        'ok'
      );
      schedExpandedRunsKey = key;
      await Promise.all([
        fetchSchedules({ silent: true }),
        fetchScheduleRuns(id, engine || 'local', { silent: true }),
      ]);
    } catch (err) {
      if (!destroyed) toast(err?.message || '立即执行失败', 'danger');
    } finally {
      schedRunningKey = '';
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function handleDeleteSchedule(id, engine) {
    if (!id) return;
    const normEng = engine || 'local';
    try {
      await apiDelete(
        `/api/agent-chat/schedules/${encodeURIComponent(id)}?engine=${encodeURIComponent(normEng)}`
      );
      if (destroyed) return;
      schedConfirmDeleteKey = '';
      if (schedExpandedRunsKey === `${normEng}:${id}`) {
        schedExpandedRunsKey = '';
      }
      toast('已删除该定时任务', 'ok');
      await fetchSchedules({ silent: true });
    } catch (err) {
      toast(err?.message || '删除定时任务失败', 'danger');
    }
  }

  async function fetchScheduleRuns(id, engine, { silent = false } = {}) {
    if (!id) return;
    const normEng = engine || 'local';
    const key = `${normEng}:${id}`;
    if (!silent) {
      const prev = schedRunsByKey.get(key);
      schedRunsByKey.set(key, { loading: true, items: prev?.items || [], error: '' });
      render({ preserveFocus: true });
    }
    try {
      const res = await apiGet(
        `/api/agent-chat/schedules/${encodeURIComponent(id)}/runs?engine=${encodeURIComponent(normEng)}`
      );
      if (destroyed) return;
      schedRunsByKey.set(key, {
        loading: false,
        items: Array.isArray(res?.items) ? res.items : [],
        error: '',
      });
      render({ preserveFocus: true });
    } catch (err) {
      if (destroyed) return;
      schedRunsByKey.set(key, {
        loading: false,
        items: [],
        error: err?.message || '读取执行记录失败',
      });
      render({ preserveFocus: true });
    }
  }

  async function toggleScheduleRunDetail(reportId, engine) {
    if (!reportId) return;
    const normEng = engine || 'local';
    const key = `${normEng}:${reportId}`;
    if (schedOpenRunDetailKey === key) {
      schedOpenRunDetailKey = '';
      render({ preserveFocus: true });
      return;
    }
    schedOpenRunDetailKey = key;
    if (schedRunDetailByKey.has(key) && schedRunDetailByKey.get(key)?.detail) {
      render({ preserveFocus: true });
      return;
    }
    schedRunDetailByKey.set(key, { loading: true, detail: null, error: '' });
    render({ preserveFocus: true });
    try {
      const res = await apiGet(
        `/api/agent-chat/schedule-runs/${encodeURIComponent(reportId)}?engine=${encodeURIComponent(normEng)}`
      );
      if (destroyed) return;
      const detail = res?.detail || res?.report || res;
      schedRunDetailByKey.set(key, { loading: false, detail, error: '' });
      render({ preserveFocus: true });
    } catch (err) {
      if (destroyed) return;
      schedRunDetailByKey.set(key, {
        loading: false,
        detail: null,
        error: err?.message || '读取执行详情失败',
      });
      render({ preserveFocus: true });
    }
  }

  async function jumpToScheduledRoomMessage(targetRoomId, targetMsgId = '') {
    if (!targetRoomId) return;
    if (pageMode !== 'chat' && typeof ctx?.navigate === 'function') {
      ctx.navigate('agent-chat', { roomId: targetRoomId, jumpMsgId: targetMsgId || '' });
      return;
    }
    activeRoomId = targetRoomId;
    replyToMessages = [];
    await fetchRoomMessages({ silent: false, scrollBottom: !targetMsgId });
    schedulePoll();
    if (targetMsgId) {
      flashMessageInDom(targetMsgId);
    }
  }

  // ===========================================================================
  // Tab 4: 🔌 MCP 底座接入 API & State Actions
  // ===========================================================================

  function isRoleAllowedOnMcpServer(srv, roleId) {
    const list = Array.isArray(srv?.allowedRoles) ? srv.allowedRoles : [];
    return list.includes('*') || list.includes(roleId);
  }

  function getMcpServerAllowedRoleIds(srv) {
    const list = Array.isArray(srv?.allowedRoles) ? srv.allowedRoles : [];
    if (list.includes('*')) return roles.map((r) => r.id);
    return list.filter((id) => roles.some((r) => r.id === id));
  }

  function getMcpServerRawAllowedRoleIds(srv) {
    const list = Array.isArray(srv?.allowedRoles) ? srv.allowedRoles : [];
    if (list.includes('*')) {
      return Array.from(
        new Set([
          ...roles.map((r) => r.id),
          ...list.map((id) => String(id || '').trim()).filter((id) => id && id !== '*'),
        ])
      );
    }
    return Array.from(new Set(list.map((id) => String(id || '').trim()).filter(Boolean)));
  }

  function getCoreOpsRoleIds() {
    const picked = roles
      .filter(
        (r) =>
          r.isSteward ||
          /^(chief|operator|ops|sre|admin|steward)$/i.test(String(r.id || '')) ||
          /(主助理|总管|运维|巡检)/i.test(String(r.name || ''))
      )
      .map((r) => r.id);
    return picked.length ? picked : roles.slice(0, 2).map((r) => r.id);
  }

  async function handleUpdateMcpServerRoles(serverId, nextAllowedRoles, customMsg = '') {
    if (!serverId || mcpSavingServerId === serverId) return false;
    const cleanRoles = Array.from(
      new Set(
        (Array.isArray(nextAllowedRoles) ? nextAllowedRoles : [])
          .map((x) => String(x || '').trim())
          .filter(Boolean)
      )
    );
    mcpSavingServerId = serverId;
    render({ preserveFocus: true });
    try {
      const res = await apiPut(`/api/mcp-admin/servers/${encodeURIComponent(serverId)}/roles`, {
        allowedRoles: cleanRoles,
      });
      if (destroyed) return false;
      if (Array.isArray(res?.mcpServers)) {
        mcpData = { ...(mcpData || {}), mcpServers: res.mcpServers };
      } else if (res?.server && Array.isArray(mcpData?.mcpServers)) {
        mcpData = {
          ...mcpData,
          mcpServers: mcpData.mcpServers.map((s) => (s.id === serverId ? { ...s, ...res.server } : s)),
        };
      } else if (Array.isArray(mcpData?.mcpServers)) {
        mcpData = {
          ...mcpData,
          mcpServers: mcpData.mcpServers.map((s) => (s.id === serverId ? { ...s, allowedRoles: cleanRoles } : s)),
        };
      }
      const srvObj = (mcpData?.mcpServers || []).find((s) => s.id === serverId);
      toast(customMsg || `已更新「${srvObj?.name || serverId}」授权角色（${cleanRoles.length} 个）`, 'ok');
      return true;
    } catch (err) {
      if (!destroyed) toast(err?.message || '更新 MCP 角色授权失败', 'danger');
      return false;
    } finally {
      mcpSavingServerId = '';
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function handleToggleRoleMcpServer(serverId, roleId) {
    const srv = (mcpData?.mcpServers || []).find((s) => s.id === serverId);
    if (!srv || !srv.editableRoles || !roleId) return false;
    const curIds = new Set(getMcpServerRawAllowedRoleIds(srv));
    const willAllow = !curIds.has(roleId);
    if (willAllow) curIds.add(roleId);
    else curIds.delete(roleId);
    const roleName = roles.find((r) => r.id === roleId)?.name || roleId;
    return handleUpdateMcpServerRoles(
      serverId,
      Array.from(curIds),
      willAllow ? `已为「${roleName}」接入 ${srv.name}` : `已取消「${roleName}」的 ${srv.name} 授权`
    );
  }

  function getMcpServerIconMeta(srv) {
    const id = String(srv?.id || '').toLowerCase();
    const name = String(srv?.name || '').toLowerCase();
    if (id === 'gitlab' || id.includes('gitlab') || name.includes('gitlab')) {
      return { tone: 'amber', svg: AC_ICONS.gitlab, label: 'GitLab' };
    }
    if (id === 'github' || id.includes('github') || name.includes('github')) {
      return { tone: 'slate', svg: AC_ICONS.github, label: 'GitHub' };
    }
    if (id === 'fnos' || /\b(fnos|nas)\b/.test(id) || name.includes('飞牛') || name.includes('nas')) {
      return { tone: 'teal', svg: AC_ICONS.hardDrive, label: 'NAS' };
    }
    if (id === 'home-assets' || id.includes('asset') || name.includes('资产')) {
      return { tone: 'amber', svg: AC_ICONS.package, label: '资产' };
    }
    if (id === 'connected-services' || id.includes('connected') || id.includes('cloud')) {
      return { tone: 'indigo', svg: AC_ICONS.cloud, label: '云服务' };
    }
    if (id === 'homenet' || id.includes('homenet')) {
      return { tone: 'blue', svg: AC_ICONS.network, label: 'HomeNet' };
    }
    return { tone: 'violet', svg: AC_ICONS.plug, label: 'MCP' };
  }

  async function ensureMcpIconList(force = false) {
    if (!force && mcpIconsLoaded) return mcpIconList;
    if (mcpIconsLoadingPromise) return mcpIconsLoadingPromise;
    mcpIconsLoadingPromise = (async () => {
      try {
        const res = await apiGet('/api/iconhub/icons');
        if (destroyed) return mcpIconList;
        mcpIconList = Array.isArray(res?.icons) ? res.icons : [];
        mcpIconsLoaded = true;
        return mcpIconList;
      } catch (err) {
        if (!destroyed) toast(err?.message || '加载 IconHub 图标库失败', 'warn');
        return mcpIconList;
      } finally {
        mcpIconsLoadingPromise = null;
      }
    })();
    return mcpIconsLoadingPromise;
  }

  async function handleUpdateMcpServerIcon(serverId, iconUrl) {
    if (!serverId) return false;
    const cleanUrl = String(iconUrl || '').trim();
    mcpSavingServerId = serverId;
    render({ preserveFocus: true });
    try {
      const res = await apiPut(`/api/mcp-admin/servers/${encodeURIComponent(serverId)}/icon`, {
        iconUrl: cleanUrl,
      });
      if (destroyed) return false;
      if (Array.isArray(res?.mcpServers)) {
        mcpData = { ...(mcpData || {}), mcpServers: res.mcpServers };
      } else if (res?.server && Array.isArray(mcpData?.mcpServers)) {
        mcpData = {
          ...mcpData,
          mcpServers: mcpData.mcpServers.map((s) => (s.id === serverId ? { ...s, ...res.server } : s)),
        };
      } else if (Array.isArray(mcpData?.mcpServers)) {
        mcpData = {
          ...mcpData,
          mcpServers: mcpData.mcpServers.map((s) => (s.id === serverId ? { ...s, iconUrl: cleanUrl } : s)),
        };
      }
      toast('已更新 MCP 图标', 'ok');
      return true;
    } catch (err) {
      if (!destroyed) toast(err?.message || '更新 MCP 图标失败', 'danger');
      return false;
    } finally {
      mcpSavingServerId = '';
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function handleAddRoleToMcpServer(serverId, roleId) {
    const srv = (mcpData?.mcpServers || []).find((s) => s.id === serverId);
    if (!srv || !srv.editableRoles || !roleId) return false;
    const curIds = new Set(getMcpServerRawAllowedRoleIds(srv));
    if (curIds.has(roleId)) return true;
    curIds.add(roleId);
    const roleName = roles.find((r) => r.id === roleId)?.name || roleId;
    return handleUpdateMcpServerRoles(
      serverId,
      Array.from(curIds),
      `已为「${roleName}」接入 ${srv.name || serverId}`
    );
  }

  async function handleRemoveRoleFromMcpServer(serverId, roleId) {
    const srv = (mcpData?.mcpServers || []).find((s) => s.id === serverId);
    if (!srv || !srv.editableRoles || !roleId) return false;
    const nextIds = getMcpServerRawAllowedRoleIds(srv).filter((id) => id !== roleId);
    const roleName = roles.find((r) => r.id === roleId)?.name || roleId;
    return handleUpdateMcpServerRoles(
      serverId,
      nextIds,
      `已取消「${roleName}」的 ${srv.name || serverId} 授权`
    );
  }

  async function handleDeleteCustomMcpServer(srv) {
    if (!srv?.id) return false;
    const confirmed = await confirmAction({
      title: '删除自定义 MCP 服务',
      message: `确定删除「${srv.name || srv.id}」吗？删除后已授权角色将不再调用该端点。`,
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!confirmed || destroyed) return false;
    mcpSavingServerId = srv.id;
    render({ preserveFocus: true });
    try {
      const res = await apiDelete(`/api/mcp-admin/servers/${encodeURIComponent(srv.id)}`);
      if (destroyed) return false;
      if (Array.isArray(res?.mcpServers)) {
        mcpData = { ...(mcpData || {}), mcpServers: res.mcpServers };
      } else if (Array.isArray(mcpData?.mcpServers)) {
        mcpData = {
          ...mcpData,
          mcpServers: mcpData.mcpServers.filter((s) => s.id !== srv.id),
        };
      }
      toast(`已删除自定义 MCP「${srv.name || srv.id}」`, 'ok');
      return true;
    } catch (err) {
      if (!destroyed) toast(err?.message || '删除自定义 MCP 失败', 'danger');
      return false;
    } finally {
      mcpSavingServerId = '';
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  function closeMcpAddRolePopover() {
    if (!activeMcpRolePop) return;
    const { el, anchor, onOutside, onKey, onScroll } = activeMcpRolePop;
    activeMcpRolePop = null;
    if (anchor) anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onScroll);
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  function openMcpAddRolePopover(anchorBtn, serverId) {
    if (!anchorBtn || !serverId) return;
    if (activeMcpRolePop && activeMcpRolePop.anchor === anchorBtn) {
      closeMcpAddRolePopover();
      return;
    }
    closeMcpAddRolePopover();

    const srv = (mcpData?.mcpServers || []).find((s) => s.id === serverId);
    if (!srv || !srv.editableRoles) return;
    const allowedSet = new Set(getMcpServerAllowedRoleIds(srv));
    const unassignedRoles = roles.filter((r) => !allowedSet.has(r.id));
    if (!unassignedRoles.length) return;

    const pop = document.createElement('div');
    pop.id = 'acMcpAddRolePopover';
    pop.className = 'ac-role-assign-pop ac-mcp-role-pop';
    pop.setAttribute('role', 'menu');
    pop.setAttribute('aria-label', `为 ${srv.name || serverId} 添加授权角色`);

    pop.innerHTML = `
      <div class="ac-rap-head ac-mcp-pop-head">
        <span>添加授权角色 (${unassignedRoles.length})</span>
        <button type="button" class="ac-mcp-pop-all-btn" data-mcp-pop-add-all="1">全部添加</button>
      </div>
      <div class="ac-rap-list ac-mcp-pop-list">
        ${unassignedRoles
          .map((r) => {
            const desc = String(r.roleDesc || r.desc || r.title || '协作角色').trim();
            return `
              <button
                type="button"
                class="ac-rap-item ac-mcp-pop-item"
                role="menuitem"
                data-mcp-pop-role="${esc(r.id)}"
              >
                <span class="ac-rap-av">${renderRoleAvatar(r, 'xs')}</span>
                <span class="ac-rap-info">
                  <span class="ac-rap-name">${esc(r.name || r.id)}</span>
                  <span class="ac-mcp-pop-desc">${esc(desc)}</span>
                </span>
                <span class="ac-mcp-pop-plus" aria-hidden="true">+</span>
              </button>
            `;
          })
          .join('')}
      </div>
    `;

    document.body.appendChild(pop);
    anchorBtn.setAttribute('aria-expanded', 'true');

    const rect = anchorBtn.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 6;
    let top = rect.bottom + gap;
    let flipUp = false;
    if (top + popRect.height > vh - 12 && rect.top - gap - popRect.height >= 12) {
      top = rect.top - gap - popRect.height;
      flipUp = true;
    }
    let left = rect.left;
    if (left + popRect.width > vw - 12) {
      left = Math.max(12, rect.right - popRect.width);
    }
    pop.style.top = `${Math.max(12, Math.round(top))}px`;
    pop.style.left = `${Math.max(12, Math.round(left))}px`;
    if (flipUp) pop.classList.add('is-flip-up');

    pop.querySelector('[data-mcp-pop-add-all]')?.addEventListener('click', () => {
      closeMcpAddRolePopover();
      const mergedIds = Array.from(new Set([...getMcpServerRawAllowedRoleIds(srv), ...roles.map((r) => r.id)]));
      handleUpdateMcpServerRoles(
        serverId,
        mergedIds,
        `已为「${srv.name || serverId}」授权全部角色`
      );
    });

    pop.querySelectorAll('[data-mcp-pop-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-mcp-pop-role') || '';
        closeMcpAddRolePopover();
        if (rid) handleAddRoleToMcpServer(serverId, rid);
      });
    });

    const onOutside = (ev) => {
      if (!pop.contains(ev.target) && !anchorBtn.contains(ev.target)) {
        closeMcpAddRolePopover();
      }
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') closeMcpAddRolePopover();
    };
    const onScroll = (ev) => {
      if (ev?.target && pop.contains(ev.target)) return;
      closeMcpAddRolePopover();
    };
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    activeMcpRolePop = { el: pop, anchor: anchorBtn, onOutside, onKey, onScroll };
  }

  function openMcpIconPickerModal({ serverId = '', serverName = '', currentIcon = '', onSelect } = {}) {
    closeMcpAddRolePopover();
    let activeCat = 'all';
    let query = '';
    const cleanCurrent = String(currentIcon || '').trim();

    openModal({
      title: serverName ? `选择 MCP 图标 · ${serverName}` : '选择 MCP 图标',
      subtitle: '复用 IconHub 图标库，支持搜索、按分类筛选或恢复默认图标',
      width: 660,
      contentHtml: `
        <div class="ac-mcp-icon-modal-body">
          <div class="ac-mcp-icon-modal-toolbar">
            <div class="ac-mcp-icon-modal-search">
              ${AC_ICONS.search}
              <input id="acMcpIconModalSearch" type="text" placeholder="搜索图标名称、标识或分类…" autocomplete="off" />
            </div>
            <span class="ac-mcp-icon-modal-count mono" id="acMcpIconModalCount">加载中…</span>
          </div>
          <div class="ac-mcp-icon-modal-cats" id="acMcpIconModalCats"></div>
          <div class="ac-mcp-icon-modal-grid" id="acMcpIconModalGrid">
            <div class="ac-mcp-icon-modal-empty">正在加载 IconHub 图标库…</div>
          </div>
          <div class="ac-mcp-icon-modal-foot">
            <div class="ac-mcp-icon-modal-foot-left">
              <button type="button" class="ac-btn subtle sm" id="acMcpIconModalUpload">去 IconHub 上传 ↗</button>
              <button type="button" class="ac-btn subtle sm" id="acMcpIconModalReset">恢复默认图标</button>
            </div>
            <button type="button" class="ac-btn subtle sm" id="acMcpIconModalCancel">取消</button>
          </div>
        </div>
      `,
      onMount(modalBody) {
        const searchEl = modalBody.querySelector('#acMcpIconModalSearch');
        const countEl = modalBody.querySelector('#acMcpIconModalCount');
        const catsEl = modalBody.querySelector('#acMcpIconModalCats');
        const gridEl = modalBody.querySelector('#acMcpIconModalGrid');

        const drawCats = (icons) => {
          if (!catsEl) return;
          const categories = Array.from(
            new Set(icons.map((i) => String(i.category || '').trim()).filter(Boolean))
          );
          if (categories.length <= 1) {
            catsEl.innerHTML = '';
            catsEl.style.display = 'none';
            return;
          }
          catsEl.style.display = 'flex';
          catsEl.innerHTML = `
            <button type="button" class="ac-mcp-icon-cat ${activeCat === 'all' ? 'active' : ''}" data-mcp-icon-cat="all">全部</button>
            ${categories
              .map(
                (cat) =>
                  `<button type="button" class="ac-mcp-icon-cat ${activeCat === cat ? 'active' : ''}" data-mcp-icon-cat="${esc(cat)}">${esc(cat)}</button>`
              )
              .join('')}
          `;
          catsEl.querySelectorAll('[data-mcp-icon-cat]').forEach((btn) => {
            btn.addEventListener('click', () => {
              activeCat = btn.getAttribute('data-mcp-icon-cat') || 'all';
              catsEl.querySelectorAll('[data-mcp-icon-cat]').forEach((b) => {
                b.classList.toggle('active', b === btn);
              });
              drawGrid(mcpIconList);
            });
          });
        };

        const drawGrid = (icons) => {
          if (!gridEl || !document.body.contains(gridEl)) return;
          const kw = query.trim().toLowerCase();
          const filtered = icons.filter((ic) => {
            if (activeCat !== 'all' && String(ic.category || '').trim() !== activeCat) return false;
            if (!kw) return true;
            return (
              String(ic.name || '').toLowerCase().includes(kw) ||
              String(ic.slug || '').toLowerCase().includes(kw) ||
              String(ic.category || '').toLowerCase().includes(kw)
            );
          });

          if (countEl) {
            countEl.textContent =
              kw || activeCat !== 'all'
                ? `${filtered.length} / ${icons.length}`
                : `${icons.length} 个`;
          }

          if (!filtered.length) {
            gridEl.innerHTML = `<div class="ac-mcp-icon-modal-empty">未找到匹配的图标，可更换关键词或前往 IconHub 上传</div>`;
            return;
          }

          gridEl.innerHTML = filtered
            .map((ic) => {
              const iconSrc = safeUrl(ic.url, { allowRelative: true });
              if (!iconSrc) return '';
              const isSelected =
                Boolean(cleanCurrent) &&
                (cleanCurrent === ic.url || (ic.legacyUrl && cleanCurrent === ic.legacyUrl));
              const fallbackTxt = String(ic.name || ic.slug || serverName || 'M').trim().slice(0, 2).toUpperCase();
              return `
                <button
                  type="button"
                  class="ac-mcp-icon-tile ${isSelected ? 'is-selected' : ''}"
                  data-mcp-pick-icon="${esc(iconSrc)}"
                  title="${esc(ic.name || ic.slug)}${ic.category ? ` · ${esc(ic.category)}` : ''}"
                >
                  <span class="ac-mcp-icon-tile-check" aria-hidden="true">${AC_ICONS.check}</span>
                  <span class="ac-mcp-icon-tile-img">
                    <img src="${esc(iconSrc)}" alt="${esc(ic.name || ic.slug)}" data-mcp-tile-fb="${esc(fallbackTxt)}" loading="lazy" />
                  </span>
                  <span class="ac-mcp-icon-tile-name">${esc(ic.name || ic.slug)}</span>
                </button>
              `;
            })
            .join('');

          gridEl.querySelectorAll('img[data-mcp-tile-fb]').forEach((img) => {
            img.addEventListener('error', () => {
              const fb = document.createElement('span');
              fb.className = 'ac-mcp-icon-monogram';
              fb.setAttribute('aria-hidden', 'true');
              fb.textContent = img.getAttribute('data-mcp-tile-fb') || 'M';
              img.replaceWith(fb);
            });
          });

          gridEl.querySelectorAll('[data-mcp-pick-icon]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const picked = btn.getAttribute('data-mcp-pick-icon') || '';
              closeModal(false);
              if (typeof onSelect === 'function') onSelect(picked);
            });
          });
        };

        searchEl?.addEventListener('input', () => {
          query = searchEl.value || '';
          drawGrid(mcpIconList);
        });

        modalBody.querySelector('#acMcpIconModalReset')?.addEventListener('click', () => {
          closeModal(false);
          if (typeof onSelect === 'function') onSelect('');
        });

        modalBody.querySelector('#acMcpIconModalCancel')?.addEventListener('click', () => {
          closeModal(false);
        });

        modalBody.querySelector('#acMcpIconModalUpload')?.addEventListener('click', () => {
          closeModal(true);
          closeDrawer(true);
          if (typeof ctx?.store?.navigate === 'function') {
            ctx.store.navigate('iconhub');
          } else if (typeof ctx?.navigate === 'function') {
            ctx.navigate('iconhub');
          }
        });

        const hydrate = (icons) => {
          if (!document.body.contains(modalBody)) return;
          drawCats(icons);
          drawGrid(icons);
        };

        if (mcpIconsLoaded) {
          hydrate(mcpIconList);
        } else {
          ensureMcpIconList().then((icons) => hydrate(icons));
        }

        setTimeout(() => searchEl?.focus({ preventScroll: true }), 40);
      },
    });
  }

  function openMcpServerEditorDrawer(existingServer = null) {
    closeMcpAddRolePopover();
    const isEdit = Boolean(existingServer && existingServer.id);
    let draftIconUrl = String(existingServer?.iconUrl || '').trim();
    const preservedRemoteRoles = isEdit
      ? getMcpServerRawAllowedRoleIds(existingServer).filter((id) => !roles.some((r) => r.id === id))
      : [];
    const initialRoles = isEdit
      ? getMcpServerAllowedRoleIds(existingServer)
      : (() => {
          const core = getCoreOpsRoleIds();
          return core.length ? core : roles.map((r) => r.id);
        })();
    let selectedRoles = new Set(initialRoles);
    let tokenVisible = false;
    let submitting = false;

    const initialToolsStr = Array.isArray(existingServer?.toolsSummary)
      ? existingServer.toolsSummary.filter(Boolean).join(', ')
      : typeof existingServer?.toolsSummary === 'string'
        ? existingServer.toolsSummary
        : '';
    const hasAuthToken = Boolean(existingServer?.hasAuthToken);

    const renderPreviewInner = (urlStr) => {
      const safeSrc = safeUrl(urlStr, { allowRelative: true });
      if (safeSrc) {
        return `<img src="${esc(safeSrc)}" alt="" class="ac-mcp-server-ico-img" id="acMcpEdPreviewImg" />`;
      }
      const meta = getMcpServerIconMeta(existingServer || { isCustom: true });
      return meta.svg;
    };

    openDrawer({
      title: isEdit ? '编辑自定义 MCP 服务' : '添加自定义 MCP 服务',
      subtitle: isEdit
        ? `修改「${existingServer.name || existingServer.id}」的端点、认证信息与授权角色`
        : '接入标准 Streamable HTTP / SSE MCP 服务并分配给 AI 角色',
      width: 520,
      contentHtml: `
        <form id="acMcpEditorForm" class="ac-mcp-ed-form" autocomplete="off">
          <div class="ac-mcp-ed-icon-row">
            <div class="ac-mcp-ed-icon-preview ${draftIconUrl ? 'has-custom-img' : ''}" id="acMcpEdIconPreview">
              ${renderPreviewInner(draftIconUrl)}
            </div>
            <div class="ac-mcp-ed-icon-meta">
              <div class="ac-mcp-ed-icon-title">服务图标</div>
              <div class="ac-mcp-ed-icon-sub">从 IconHub 选择专属图标，留空则显示默认样式</div>
              <div class="ac-mcp-ed-icon-btns">
                <button type="button" class="ac-btn subtle sm" id="acMcpEdPickIcon">
                  ${AC_ICONS.image}<span>选择图标</span>
                </button>
                <button type="button" class="ac-btn subtle sm" id="acMcpEdClearIcon" ${draftIconUrl ? '' : 'disabled'}>
                  <span>清除</span>
                </button>
              </div>
            </div>
          </div>

          <div class="ac-mcp-ed-field">
            <label class="ac-mcp-ed-lbl" for="acMcpEdName">服务名称 <span class="ac-mcp-ed-req">*</span></label>
            <input
              type="text"
              class="ac-input"
              id="acMcpEdName"
              maxlength="80"
              placeholder="例如：GitHub MCP"
              value="${esc(existingServer?.name || '')}"
              required
            />
          </div>

          <div class="ac-mcp-ed-field">
            <label class="ac-mcp-ed-lbl" for="acMcpEdUrl">MCP 端点 URL <span class="ac-mcp-ed-req">*</span></label>
            <input
              type="url"
              class="ac-input mono"
              id="acMcpEdUrl"
              maxlength="512"
              placeholder="https://mcp.example.com/mcp"
              value="${esc(existingServer?.endpoint || existingServer?.url || existingServer?.endpointUrl || '')}"
              required
            />
            <span class="ac-mcp-ed-hint">支持 Streamable HTTP 或 SSE 协议地址（http:// 或 https://）</span>
          </div>

          <div class="ac-mcp-ed-field">
            <label class="ac-mcp-ed-lbl" for="acMcpEdDesc">服务说明 <span class="ac-mcp-ed-opt">可选</span></label>
            <textarea
              class="ac-textarea"
              id="acMcpEdDesc"
              rows="2"
              maxlength="300"
              placeholder="简述该 MCP 提供的能力或适用场景"
            >${esc(existingServer?.description || '')}</textarea>
          </div>

          <div class="ac-mcp-ed-field">
            <label class="ac-mcp-ed-lbl" for="acMcpEdTools">工具标签 <span class="ac-mcp-ed-opt">可选</span></label>
            <input
              type="text"
              class="ac-input mono"
              id="acMcpEdTools"
              maxlength="300"
              placeholder="逗号分隔，如：search, issues, pr"
              value="${esc(initialToolsStr)}"
            />
          </div>

          <div class="ac-mcp-ed-auth-box">
            <div class="ac-mcp-ed-auth-head">
              <span class="ac-mcp-ed-lbl" style="margin:0;">认证 Header 与 Token <span class="ac-mcp-ed-opt">可选</span></span>
              ${isEdit && hasAuthToken ? `<span class="ac-pill ok">已配置密钥</span>` : ''}
            </div>
            <div class="ac-mcp-ed-auth-grid">
              <input
                type="text"
                class="ac-input mono"
                id="acMcpEdAuthHeader"
                maxlength="64"
                placeholder="Authorization"
                value="${esc(existingServer?.authHeaderName || existingServer?.authHeader || 'Authorization')}"
                aria-label="认证 Header 名称"
              />
              <div class="ac-mcp-ed-token-wrap">
                <input
                  type="password"
                  class="ac-input mono"
                  id="acMcpEdAuthToken"
                  maxlength="512"
                  autocomplete="new-password"
                  placeholder="${esc(isEdit && hasAuthToken ? '已配置（留空保持不变）' : 'Bearer xxx 或 API Token')}"
                  aria-label="认证 Token"
                />
                <button
                  type="button"
                  class="ac-mcp-ed-eye-btn"
                  id="acMcpEdToggleToken"
                  title="显示/隐藏 Token"
                  aria-label="显示/隐藏 Token"
                >${AC_ICONS.eye}</button>
              </div>
            </div>
            ${
              isEdit && hasAuthToken
                ? `
              <label class="ac-mcp-ed-clear-tok">
                <input type="checkbox" id="acMcpEdClearToken" />
                <span>清除已保存的认证 Token</span>
              </label>
            `
                : ''
            }
          </div>

          <div class="ac-mcp-ed-field">
            <div class="ac-mcp-ed-roles-head">
              <span class="ac-mcp-ed-lbl" style="margin:0;">
                授权接入角色
                <span class="mono ac-mcp-roles-cnt" id="acMcpEdRolesCount">${selectedRoles.size}/${roles.length}</span>
              </span>
              <div class="ac-mcp-ed-role-ops">
                <button type="button" class="ac-mcp-ed-mini-btn" data-ed-roles-op="all">全选</button>
                <button type="button" class="ac-mcp-ed-mini-btn" data-ed-roles-op="ops">默认</button>
                <button type="button" class="ac-mcp-ed-mini-btn" data-ed-roles-op="none">清空</button>
              </div>
            </div>
            <div class="ac-mcp-ed-roles-grid" id="acMcpEdRolesGrid"></div>
          </div>

          <div class="ac-mcp-ed-foot">
            <button type="button" class="ac-btn subtle" id="acMcpEdCancel">取消</button>
            <button type="submit" class="ac-btn primary" id="acMcpEdSubmit">
              ${isEdit ? AC_ICONS.check : AC_ICONS.plus}
              <span>${isEdit ? '保存修改' : '添加 MCP'}</span>
            </button>
          </div>
        </form>
      `,
      onMount(drawerBodyEl) {
        const formEl = drawerBodyEl.querySelector('#acMcpEditorForm');
        const previewEl = drawerBodyEl.querySelector('#acMcpEdIconPreview');
        const clearIconBtn = drawerBodyEl.querySelector('#acMcpEdClearIcon');
        const nameEl = drawerBodyEl.querySelector('#acMcpEdName');
        const urlEl = drawerBodyEl.querySelector('#acMcpEdUrl');
        const descEl = drawerBodyEl.querySelector('#acMcpEdDesc');
        const toolsEl = drawerBodyEl.querySelector('#acMcpEdTools');
        const headerEl = drawerBodyEl.querySelector('#acMcpEdAuthHeader');
        const tokenEl = drawerBodyEl.querySelector('#acMcpEdAuthToken');
        const toggleTokenBtn = drawerBodyEl.querySelector('#acMcpEdToggleToken');
        const clearTokenEl = drawerBodyEl.querySelector('#acMcpEdClearToken');
        const rolesGridEl = drawerBodyEl.querySelector('#acMcpEdRolesGrid');
        const rolesCountEl = drawerBodyEl.querySelector('#acMcpEdRolesCount');
        const submitBtn = drawerBodyEl.querySelector('#acMcpEdSubmit');

        const bindPreviewImgFallback = () => {
          const img = previewEl?.querySelector('#acMcpEdPreviewImg');
          if (!img) return;
          img.addEventListener('error', () => {
            if (!previewEl) return;
            previewEl.classList.remove('has-custom-img');
            previewEl.innerHTML = getMcpServerIconMeta(existingServer || { isCustom: true }).svg;
          });
        };

        const updateIconPreview = () => {
          if (previewEl) {
            previewEl.classList.toggle('has-custom-img', Boolean(safeUrl(draftIconUrl, { allowRelative: true })));
            previewEl.innerHTML = renderPreviewInner(draftIconUrl);
            bindPreviewImgFallback();
          }
          if (clearIconBtn) clearIconBtn.disabled = !draftIconUrl;
        };

        const drawRolesGrid = () => {
          if (!rolesGridEl) return;
          if (rolesCountEl) rolesCountEl.textContent = `${selectedRoles.size}/${roles.length}`;
          rolesGridEl.innerHTML = roles
            .map((r) => {
              const on = selectedRoles.has(r.id);
              return `
                <button
                  type="button"
                  class="ac-mcp-role-chip ${on ? 'is-checked' : ''}"
                  data-ed-role-id="${esc(r.id)}"
                >
                  ${renderRoleAvatar(r, 'xs')}
                  <span>${esc(r.name || r.id)}</span>
                  ${on ? '<span class="ac-mcp-role-chk">✓</span>' : ''}
                </button>
              `;
            })
            .join('');
          rolesGridEl.querySelectorAll('[data-ed-role-id]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const rid = btn.getAttribute('data-ed-role-id') || '';
              if (!rid) return;
              if (selectedRoles.has(rid)) selectedRoles.delete(rid);
              else selectedRoles.add(rid);
              drawRolesGrid();
            });
          });
        };

        bindPreviewImgFallback();
        drawRolesGrid();

        drawerBodyEl.querySelector('#acMcpEdPickIcon')?.addEventListener('click', () => {
          const curName = String(nameEl?.value || existingServer?.name || '自定义 MCP').trim();
          openMcpIconPickerModal({
            serverId: existingServer?.id || '',
            serverName: curName,
            currentIcon: draftIconUrl,
            onSelect(picked) {
              draftIconUrl = String(picked || '').trim();
              updateIconPreview();
            },
          });
        });

        clearIconBtn?.addEventListener('click', () => {
          draftIconUrl = '';
          updateIconPreview();
        });

        toggleTokenBtn?.addEventListener('click', () => {
          tokenVisible = !tokenVisible;
          if (tokenEl) tokenEl.type = tokenVisible ? 'text' : 'password';
          toggleTokenBtn.innerHTML = tokenVisible ? AC_ICONS.eyeOff : AC_ICONS.eye;
        });

        clearTokenEl?.addEventListener('change', () => {
          if (!tokenEl) return;
          const clearing = Boolean(clearTokenEl.checked);
          tokenEl.disabled = clearing;
          if (clearing) tokenEl.value = '';
        });

        drawerBodyEl.querySelectorAll('[data-ed-roles-op]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const op = btn.getAttribute('data-ed-roles-op');
            if (op === 'all') {
              selectedRoles = new Set(roles.map((r) => r.id));
            } else if (op === 'ops') {
              selectedRoles = new Set(getCoreOpsRoleIds());
            } else if (op === 'none') {
              selectedRoles = new Set();
            }
            drawRolesGrid();
          });
        });

        drawerBodyEl.querySelector('#acMcpEdCancel')?.addEventListener('click', () => {
          closeDrawer(false);
        });

        formEl?.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          if (submitting) return;
          const name = String(nameEl?.value || '').trim();
          const urlRaw = String(urlEl?.value || '').trim();
          const description = String(descEl?.value || '').trim();
          const authHeader = String(headerEl?.value || '').trim() || 'Authorization';
          const authToken = String(tokenEl?.value || '').trim();
          const clearAuthToken = Boolean(clearTokenEl?.checked);
          const toolsSummary = Array.from(
            new Set(
              String(toolsEl?.value || '')
                .split(/[,，\n]+/)
                .map((x) => x.trim())
                .filter(Boolean)
            )
          );

          if (!name) {
            toast('请输入 MCP 服务名称', 'warn');
            nameEl?.focus();
            return;
          }
          if (!urlRaw) {
            toast('请输入 MCP 端点 URL', 'warn');
            urlEl?.focus();
            return;
          }
          try {
            const parsed = new URL(urlRaw);
            if (!['http:', 'https:'].includes(parsed.protocol)) {
              throw new Error('protocol');
            }
          } catch {
            toast('请输入有效的 http:// 或 https:// MCP 端点 URL', 'warn');
            urlEl?.focus();
            return;
          }

          const payload = {
            name,
            endpoint: urlRaw,
            description,
            iconUrl: draftIconUrl,
            toolsSummary,
            authHeaderName: authHeader,
            allowedRoles: Array.from(new Set([...selectedRoles, ...preservedRemoteRoles])),
          };
          if (isEdit) {
            if (clearAuthToken) {
              payload.clearAuthToken = true;
            } else if (authToken) {
              payload.authToken = authToken;
            }
          } else if (authToken) {
            payload.authToken = authToken;
          }

          submitting = true;
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = `<span>${isEdit ? '保存中…' : '添加中…'}</span>`;
          }
          try {
            const res = isEdit
              ? await apiPut(`/api/mcp-admin/servers/${encodeURIComponent(existingServer.id)}`, payload)
              : await apiPost('/api/mcp-admin/servers', payload);
            if (destroyed) return;
            if (Array.isArray(res?.mcpServers)) {
              mcpData = { ...(mcpData || {}), mcpServers: res.mcpServers };
              render({ preserveFocus: true });
            } else {
              await fetchMcpOverview({ silent: true });
            }
            toast(isEdit ? `已更新 MCP「${name}」` : `已添加自定义 MCP「${name}」`, 'ok');
            closeDrawer(false);
          } catch (err) {
            if (!destroyed) toast(err?.message || (isEdit ? '保存 MCP 服务失败' : '添加 MCP 服务失败'), 'danger');
          } finally {
            submitting = false;
            if (submitBtn && document.body.contains(submitBtn)) {
              submitBtn.disabled = false;
              submitBtn.innerHTML = `${isEdit ? AC_ICONS.check : AC_ICONS.plus}<span>${isEdit ? '保存修改' : '添加 MCP'}</span>`;
            }
          }
        });

        setTimeout(() => nameEl?.focus({ preventScroll: true }), 40);
      },
    });
  }

  async function fetchMcpOverview({ silent = false } = {}) {
    if (!silent) {
      mcpLoading = true;
      mcpError = '';
      render({ preserveFocus: true });
    }
    try {
      const data = await apiGet('/api/mcp-admin/overview');
      if (destroyed) return;
      mcpData = data;
      const catalog = Array.isArray(data?.toolsCatalog) ? data.toolsCatalog : [];
      if (catalog.length && (!mcpSelectedToolName || !catalog.some((t) => t.name === mcpSelectedToolName))) {
        mcpSelectedToolName = catalog[0].name;
        mcpTestArgsText = buildSampleMcpArgs(catalog[0]);
      }
      mcpLoading = false;
      mcpError = '';
      syncGlobalAiSummary();
      render({ preserveFocus: true });
      if (typeof activeMcpDrawerRedraw === 'function') activeMcpDrawerRedraw();
    } catch (err) {
      if (destroyed) return;
      mcpLoading = false;
      mcpError = err?.message || '加载 MCP 服务总览失败';
      render({ preserveFocus: true });
      if (typeof activeMcpDrawerRedraw === 'function') activeMcpDrawerRedraw();
    }
  }

  async function handleCreateMcpToken(rawInputName) {
    if (mcpCreatingToken) return;
    if (typeof rawInputName === 'string') {
      mcpTokenName = rawInputName;
    } else {
      const nameInput = document.querySelector('#acMcpTokenName');
      if (nameInput) mcpTokenName = nameInput.value;
    }
    const cleanName = String(mcpTokenName || '').trim();
    if (!cleanName) {
      toast('请输入 MCP 授权令牌名称（例如：常规运维巡检）', 'warn');
      return;
    }
    const scopes = Array.from(mcpTokenScopes);
    if (!scopes.length) {
      toast('请至少勾选 1 个权限域（推荐必选 read）', 'warn');
      return;
    }
    mcpCreatingToken = true;
    if (typeof activeMcpDrawerRedraw === 'function') activeMcpDrawerRedraw();
    render({ preserveFocus: false });
    try {
      const res = await apiPost('/api/mcp-admin/tokens', {
        name: cleanName,
        scopes,
      });
      if (destroyed) return;
      lastCreatedRawToken = String(res?.rawToken || '');
      lastCreatedTokenName = String(res?.token?.name || cleanName);
      mcpTokenName = '';
      mcpTokenScopes = new Set(['read']);
      toast(`已签发令牌「${lastCreatedTokenName}」，请立即复制一次性明文密钥！`, 'ok');
      await fetchMcpOverview({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '创建 MCP 令牌失败', 'danger');
    } finally {
      mcpCreatingToken = false;
      if (!destroyed) {
        render({ preserveFocus: true });
        if (typeof activeMcpDrawerRedraw === 'function') activeMcpDrawerRedraw();
      }
    }
  }

  async function handleUpdateMcpToken(tokenId, patch, successMsg = '已更新令牌配置') {
    if (!tokenId) return;
    try {
      await apiPatch(`/api/mcp-admin/tokens/${encodeURIComponent(tokenId)}`, patch);
      if (destroyed) return;
      toast(successMsg, 'ok');
      await fetchMcpOverview({ silent: true });
    } catch (err) {
      toast(err?.message || '更新 MCP 令牌失败', 'danger');
    }
  }

  async function handleDeleteMcpToken(tokenId) {
    if (!tokenId) return;
    try {
      await apiDelete(`/api/mcp-admin/tokens/${encodeURIComponent(tokenId)}`);
      if (destroyed) return;
      mcpConfirmDeleteTokenId = '';
      toast('已永久吊销并删除该 MCP 令牌', 'ok');
      await fetchMcpOverview({ silent: true });
    } catch (err) {
      toast(err?.message || '吊销 MCP 令牌失败', 'danger');
    }
  }

  async function handleRunMcpTestTool() {
    if (mcpTestingTool || !mcpSelectedToolName) return;
    const argsEl = hostEl.querySelector('#acMcpTestArgs');
    if (argsEl) mcpTestArgsText = argsEl.value;
    let parsedArgs = {};
    const trimmed = String(mcpTestArgsText || '').trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          toast('工具调用参数必须是 JSON 对象（如 {}）', 'warn');
          return;
        }
        parsedArgs = parsed;
      } catch (err) {
        toast(`JSON 参数语法错误：${err?.message || '请检查括号与引号'}`, 'warn');
        return;
      }
    }

    mcpTestingTool = true;
    render({ preserveFocus: true });
    try {
      const res = await apiPost('/api/mcp-admin/test-tool', {
        toolName: mcpSelectedToolName,
        arguments: parsedArgs,
      });
      if (destroyed) return;
      mcpTestResult = res;
      if (res?.ok && !res?.isError) {
        toast(`工具 ${mcpSelectedToolName} 执行成功（${res.durationMs ?? 0}ms）`, 'ok');
      } else {
        toast(`工具返回业务拦截或错误（${res?.durationMs ?? 0}ms）`, 'warn');
      }
      await fetchMcpOverview({ silent: true });
    } catch (err) {
      if (!destroyed) {
        mcpTestResult = {
          ok: false,
          toolName: mcpSelectedToolName,
          isError: true,
          durationMs: 0,
          result: { error: err?.message || '调用失败' },
        };
        toast(err?.message || '在线试跑失败', 'danger');
      }
    } finally {
      mcpTestingTool = false;
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  function openCreateRoomModal() {
    const picked = new Set(roles.map((r) => r.id));

    const bodyHtml = `
      <form id="acNewRoomForm" style="display:flex;flex-direction:column;gap:12px;" autocomplete="off">
        <div>
          <label class="ac-field-label" for="acRmName">频道名称</label>
          <input class="ac-input" id="acRmName" maxlength="40" placeholder="例如：PVE 排障（留空自动命名）" />
        </div>
        <div>
          <label class="ac-field-label" for="acRmTopic">共享背景（可选）</label>
          <input class="ac-input" id="acRmTopic" maxlength="200" placeholder="简述主题，作为协同角色共享上下文" />
        </div>
        <div>
          <div class="ac-field-label">参与协同角色（默认全选）</div>
          <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;" id="acRmRoleChecks">
            ${roles
              .map(
                (r) => `
              <label style="display:flex;align-items:center;gap:7px;padding:6px 8px;border-radius:10px;border:1px solid var(--ios-divider);background:var(--ios-surface-low);font-size:12px;cursor:pointer;">
                <input type="checkbox" name="members" value="${esc(r.id)}" ${picked.has(r.id) ? 'checked' : ''} />
                ${renderRoleAvatar(r, 'xs')}
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.name)}</span>
              </label>
            `
              )
              .join('')}
          </div>
        </div>
        <details class="ac-advanced-fold">
          <summary class="ac-advanced-fold-sum">高级设置（可选）</summary>
          <div class="ac-advanced-fold-body">
            <div class="ac-form-grid">
              <div>
                <label class="ac-field-label" for="acRmBudget">单次对话记忆上限（Tokens）</label>
                <input class="ac-input mono" id="acRmBudget" type="number" min="1500" max="32000" value="${esc(String(config?.contextBudgetTokens || 12000))}" />
              </div>
              <div style="display:flex;flex-direction:row;align-items:flex-end;margin-top:auto;">
                <label style="display:flex;align-items:center;gap:8px;height:34px;font-size:12px;cursor:pointer;">
                  <input type="checkbox" id="acRmEgm" ${config?.autoEgmReview === true ? 'checked' : ''} />
                  <span>多角色复杂任务自动复核</span>
                </label>
              </div>
            </div>
          </div>
        </details>
        <div style="display:flex;justify-content:flex-end;gap:8px;padding-top:4px;">
          <button type="button" class="ac-btn subtle" id="acRmCancel">取消</button>
          <button type="submit" class="ac-btn primary">创建并进入</button>
        </div>
      </form>
    `;

    openModal({
      title: '新建协作频道',
      width: 480,
      contentHtml: bodyHtml,
      onMount(modalBody, { close }) {
        modalBody.querySelector('#acRmCancel')?.addEventListener('click', () => close());
        modalBody.querySelector('#acNewRoomForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const now = new Date();
          const autoName = `协作频道-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
          const name = modalBody.querySelector('#acRmName')?.value.trim() || autoName;
          const selectedMembers = Array.from(
            modalBody.querySelectorAll('#acRmRoleChecks input[name="members"]:checked')
          ).map((el) => el.value);
          const members = selectedMembers.length ? selectedMembers : roles.map((r) => r.id);
          try {
            const res = await apiPost('/api/agent-chat/rooms', {
              name,
              topic: modalBody.querySelector('#acRmTopic')?.value.trim() || '',
              defaultRoleId: 'chief',
              contextBudgetTokens: Number(modalBody.querySelector('#acRmBudget')?.value || 4000),
              autoEgmReview: Boolean(modalBody.querySelector('#acRmEgm')?.checked),
              members,
            });
            closeModal();
            if (res.room?.id) activeRoomId = res.room.id;
            toast(`已创建频道 #${name}`, 'ok');
            await fetchBootstrap({ silent: true });
          } catch (err) {
            toast(err?.message || '创建频道失败', 'danger');
          }
        });
      },
    });
  }

  function openCreateRoleModal() {
    let selectedLookKey = 'planner';
    let modalAvatarGroup = '全部';

    const bodyHtml = `
      <form id="acNewRoleForm" style="display:flex;flex-direction:column;gap:11px;">
        <div>
          <div class="ac-field-label">选一只小黑（19 款栖序原版罗小黑外观 · 按做事方式挑选）</div>
          <div id="acRlAvatarGridHost">${renderAvatarPickerGrid(selectedLookKey, 'data-modal-pick-avatar', '', modalAvatarGroup, 'data-modal-avatar-group')}</div>
        </div>
        <div class="ac-form-grid">
          <div>
            <label class="ac-field-label" for="acRlName">角色名称 *</label>
            <input class="ac-input" id="acRlName" required maxlength="24" placeholder="例如：系统架构师 / 安全审计官" />
          </div>
          <div>
            <label class="ac-field-label" for="acRlModel">绑定模型</label>
            <input class="ac-input mono" id="acRlModel" list="acModelDatalist" placeholder="dsh-auto 或具体模型名" value="${esc(models[0]?.id || 'dsh-auto')}" />
            <datalist id="acModelDatalist">
              <option value="dsh-auto"></option>
              ${dedupeBaseModels(models).map((m) => `<option value="${esc(m.id)}"></option>`).join('')}
            </datalist>
          </div>
        </div>
        <div>
          <label class="ac-field-label" for="acRlDesc">职责简述 *</label>
          <input class="ac-input" id="acRlDesc" required maxlength="180" placeholder="例如：负责系统拓扑规划、WAF 攻击分析与合规审计" />
        </div>
        <div>
          <label class="ac-field-label" for="acRlKw">群管家路由关键词（逗号分隔）</label>
          <input class="ac-input" id="acRlKw" placeholder="例如：架构,拓扑,waf,安全,合规" />
        </div>
        <div>
          <label class="ac-field-label" for="acRlDef">角色定义 / System Prompt</label>
          <textarea class="ac-input" id="acRlDef" rows="3" style="height:auto;padding:8px 10px;" placeholder="描述该角色的工作规范与输出风格（连接 DSH 12 时将同步写入角色档案）"></textarea>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="ac-btn subtle" id="acRlCancel">取消</button>
          <button type="submit" class="ac-btn primary">保存角色</button>
        </div>
      </form>
    `;

    openModal({
      title: '新增角色（同步至 DSH 角色池）',
      width: 560,
      contentHtml: bodyHtml,
      onMount(modalBody, { close }) {
        const host = modalBody.querySelector('#acRlAvatarGridHost');
        const bindModalAvatarEvents = () => {
          if (!host) return;
          host.querySelectorAll('[data-modal-avatar-group]').forEach((btn) => {
            btn.addEventListener('click', () => {
              modalAvatarGroup = btn.getAttribute('data-modal-avatar-group') || '全部';
              host.innerHTML = renderAvatarPickerGrid(
                selectedLookKey,
                'data-modal-pick-avatar',
                '',
                modalAvatarGroup,
                'data-modal-avatar-group'
              );
              bindModalAvatarEvents();
            });
          });
          host.querySelectorAll('[data-modal-pick-avatar]').forEach((btn) => {
            btn.addEventListener('click', () => {
              selectedLookKey = btn.getAttribute('data-modal-pick-avatar') || 'planner';
              host.querySelectorAll('[data-modal-pick-avatar]').forEach((el) => {
                el.classList.toggle('active', el.getAttribute('data-modal-pick-avatar') === selectedLookKey);
              });
              const preset = ROLE_AVATAR_PRESET_MAP.get(selectedLookKey);
              const cap = host.querySelector('[data-avatar-caption]');
              if (preset && cap) {
                cap.innerHTML = `<b>${esc(preset.label)}</b><span>${esc(preset.desc)}</span>`;
              }
            });
          });
        };
        bindModalAvatarEvents();

        modalBody.querySelector('#acRlCancel')?.addEventListener('click', () => close());
        modalBody.querySelector('#acNewRoleForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = modalBody.querySelector('#acRlName')?.value.trim();
          const roleDesc = modalBody.querySelector('#acRlDesc')?.value.trim();
          if (!name || !roleDesc) return;
          const keywords = (modalBody.querySelector('#acRlKw')?.value || '')
            .split(/[,，\s]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          try {
            const createdRes = await apiPost('/api/agent-chat/roles', {
              name,
              roleDesc,
              desc: roleDesc,
              avatar: selectedLookKey,
              definition: modalBody.querySelector('#acRlDef')?.value.trim() || roleDesc,
              model: modalBody.querySelector('#acRlModel')?.value.trim() || 'dsh-auto',
              keywords,
            });
            closeModal();
            if (createdRes?.role?.id) {
              focusedRoleId = String(createdRes.role.id);
              roleDetailDraft = null;
              roleDetailAvatarGroup = '全部';
              settingsTab = 'roles';
            }
            toast(`已新增角色「${name}」`, 'ok');
            await fetchBootstrap({ silent: true });
          } catch (err) {
            toast(err?.message || '保存角色失败', 'danger');
          }
        });
      },
    });
  }

  async function handleChangeRoleAvatar(roleId, avatarVal) {
    const cleanLook = normalizeRoleLookKey(avatarVal) || avatarVal;
    if (!roleId || !cleanLook || savingRoleAvatarId) return;
    const roleIdx = roles.findIndex((r) => r.id === roleId);
    const prevAvatar = roleIdx >= 0 ? roles[roleIdx].avatar : '';
    if (roleIdx >= 0) {
      roles[roleIdx] = { ...roles[roleIdx], avatar: cleanLook };
    }
    savingRoleAvatarId = roleId;
    render({ preserveFocus: true });
    try {
      const res = await apiPut(`/api/agent-chat/roles/${encodeURIComponent(roleId)}`, {
        avatar: cleanLook,
      });
      if (destroyed) return;
      if (roleIdx >= 0) {
        const returnedRole = res?.role && typeof res.role === 'object' ? res.role : {};
        roles[roleIdx] = {
          ...roles[roleIdx],
          ...returnedRole,
          avatar: resolveRoleLookKey(returnedRole) === cleanLook ? returnedRole.avatar || cleanLook : cleanLook,
        };
      }
      openRoleAvatarPickerId = '';
      const rName = roleIdx >= 0 ? roles[roleIdx].name : roleId;
      const lookLabel = ROLE_AVATAR_PRESET_MAP.get(cleanLook)?.label || '罗小黑';
      toast(`已为「${rName}」换装为「${lookLabel}」`, 'ok');
    } catch (err) {
      if (roleIdx >= 0) {
        roles[roleIdx] = { ...roles[roleIdx], avatar: prevAvatar };
      }
      if (!destroyed) toast(err?.message || '更换角色头像失败', 'danger');
    } finally {
      savingRoleAvatarId = '';
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  function ensureRoleDetailDraft(roleObj) {
    if (!roleObj) return null;
    if (!roleDetailDraft || roleDetailDraft.roleId !== roleObj.id) {
      roleDetailDraft = {
        roleId: roleObj.id,
        name: String(roleObj.name || roleObj.id || ''),
        desc: String(roleObj.roleDesc || roleObj.desc || ''),
        definition: String(roleObj.definition || roleObj.systemPrompt || roleObj.roleDesc || roleObj.desc || ''),
        model: String(roleObj.model || roleObj.defaultModel || 'dsh-auto'),
        keywordsText: Array.isArray(roleObj.keywords) ? roleObj.keywords.join(', ') : '',
        avatar: resolveRoleLookKey(roleObj) || roleObj.avatar || 'custom',
        enabled: roleObj.enabled !== false,
      };
    }
    return roleDetailDraft;
  }

  function syncRoleDetailDraftFromDom() {
    if (!roleDetailDraft) return;
    const nEl = hostEl.querySelector('#acRdName');
    const dEl = hostEl.querySelector('#acRdDesc');
    const defEl = hostEl.querySelector('#acRdDef');
    const mEl = hostEl.querySelector('#acRdModel');
    const kEl = hostEl.querySelector('#acRdKeywords');
    const enEl = hostEl.querySelector('#acRdEnabled');
    if (nEl) roleDetailDraft.name = nEl.value;
    if (dEl) roleDetailDraft.desc = dEl.value;
    if (defEl) roleDetailDraft.definition = defEl.value;
    if (mEl) roleDetailDraft.model = mEl.value;
    if (kEl) roleDetailDraft.keywordsText = kEl.value;
    if (enEl) roleDetailDraft.enabled = Boolean(enEl.checked);
  }

  function getActiveSelectedRoleId() {
    if (focusedRoleId && roles.some((r) => r.id === focusedRoleId)) {
      return focusedRoleId;
    }
    return roles[0]?.id || '';
  }

  async function handleSaveRoleDetail() {
    const targetRoleId = getActiveSelectedRoleId();
    if (!targetRoleId || roleDetailSaving) return;
    focusedRoleId = targetRoleId;
    syncRoleDetailDraftFromDom();
    if (!roleDetailDraft) return;
    const name = String(roleDetailDraft.name || '').trim();
    if (!name) {
      toast('角色名称不能为空', 'warn');
      return;
    }
    const desc = String(roleDetailDraft.desc || '').trim();
    const definition = String(roleDetailDraft.definition || '').trim() || desc;
    const modelVal = String(roleDetailDraft.model || '').trim() || 'dsh-auto';
    const keywords = String(roleDetailDraft.keywordsText || '')
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const avatar = normalizeRoleLookKey(roleDetailDraft.avatar) || roleDetailDraft.avatar || 'custom';
    const enabled = Boolean(roleDetailDraft.enabled);

    roleDetailSaving = true;
    render({ preserveFocus: false });
    try {
      const res = await apiPut(`/api/agent-chat/roles/${encodeURIComponent(targetRoleId)}`, {
        name,
        desc,
        roleDesc: desc,
        definition,
        model: modelVal,
        defaultModel: modelVal === 'dsh-auto' ? '' : modelVal,
        keywords,
        avatar,
        enabled,
      });
      if (destroyed) return;
      const idx = roles.findIndex((r) => r.id === targetRoleId);
      const returned = res?.role && typeof res.role === 'object' ? res.role : {};
      if (idx >= 0) {
        roles[idx] = {
          ...roles[idx],
          ...returned,
          name,
          desc,
          roleDesc: desc,
          definition,
          model: modelVal === 'dsh-auto' ? '' : modelVal,
          defaultModel: modelVal === 'dsh-auto' ? '' : modelVal,
          keywords,
          avatar: resolveRoleLookKey(returned) === avatar ? returned.avatar || avatar : avatar,
          enabled,
        };
      }
      roleDetailDraft = null;
      broadcastChannelsSync('agent-chat');
      toast(`已保存角色「${name}」配置`, 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '保存角色配置失败', 'danger');
    } finally {
      roleDetailSaving = false;
      if (!destroyed) render({ preserveFocus: false });
    }
  }

  function renderStageRightToolsHtml() {
    const isLive = connection?.mode === 'live' && connection?.connected;
    const isGwReady = aiEngineStatus?.mode === 'model_gateway' || Boolean(aiEngineStatus?.gatewayReady);
    const isUnconfigured = aiEngineStatus?.mode === 'unconfigured';
    const connCls = isLive || isGwReady ? 'live' : 'demo';
    const connLabel = isLive
      ? `引擎在线`
      : isGwReady
        ? `引擎就绪`
        : isUnconfigured
          ? `未连接`
          : config?.hasToken
            ? `连接异常`
            : `未连接`;
    const connTitle = isLive
      ? `DSH 12 在线 · ${connection.latencyMs ?? 0}ms`
      : isGwReady
        ? `模型网关已就绪`
        : isUnconfigured || !config?.hasToken
          ? `AI 引擎未连接`
          : `DSH 连接异常`;

    return `
      ${contextStats?.continuousRemainingSec > 0 ? `<span class="ac-pill ok" title="连续直通剩余时间">直通 ${contextStats.continuousRemainingSec}s</span>` : ''}
      <button
        type="button"
        class="ac-btn subtle sm ac-stage-ico-btn"
        id="acBtnOpenHistorySearch"
        title="搜索历史对话 (Ctrl+K / ⌘K)"
        aria-label="搜索历史对话"
      >${AC_ICONS.search}</button>
      <span class="ac-conn-pill is-compact ${connCls}" role="status" title="${esc(connTitle)}">
        <span class="ac-dot"></span>
        <span>${esc(connLabel)}</span>
      </span>
      <button
        type="button"
        class="ac-btn subtle sm ac-stage-collapse-btn ${inspectorCollapsed ? 'is-collapsed' : ''}"
        id="acBtnToggleRight"
        title="${inspectorCollapsed ? '展开右侧栏' : '折叠右侧栏'}"
        aria-label="${inspectorCollapsed ? '展开右侧栏' : '折叠右侧栏'}"
      >${AC_ICONS.panelRight}</button>
    `;
  }

  function renderDelegatedSubagentsHtml(m, rMap, curRoom) {
    if (!m || m.senderType === 'user' || !isSingleChatParentRoom(curRoom)) return '';
    const rawList = Array.isArray(m.meta?.delegatedSubagents) ? m.meta.delegatedSubagents : [];
    if (!rawList.length) return '';

    const merged = rawList
      .filter((d) => d && typeof d === 'object')
      .map((d) => {
        const subId = String(d.subagentId || d.id || '').trim();
        const live = subId ? getSubagentById(subId) : null;
        const source = String(live?.subagentSource || d.source || 'kuro_native').trim() || 'kuro_native';
        const state = String(live?.subagentState || d.state || 'standby').trim() || 'standby';
        const roleId = String(live?.defaultRoleId || live?.dmRoleId || d.roleId || '').trim();
        const roleObj = roleId ? rMap.get(roleId) : null;
        const title = String(live?.name || d.title || d.roleName || roleObj?.name || '子代理').trim();
        const reuseCount = Math.max(Number(live?.reuseCount || 0), Number(d.reuseCount || 0));
        const model = String(live?.modelOverride || d.model || '').trim();
        const summary = String(live?.subagentSummary || d.summary || '').trim();
        const promptPreview = String(d.promptPreview || '').trim();
        const latestStep = String(
          d.latestStep || (state === 'running' ? stripMarkdownForPreview(live?.lastMessagePreview || '') : '')
        ).trim();
        const startMs = Date.parse(d.startedAt || live?.createdAt || '');
        const endMs = Date.parse(d.finishedAt || '');
        const elapsedStr =
          Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
            ? fmtElapsed(endMs - startMs)
            : '';
        return {
          subagentId: subId,
          title,
          roleId,
          roleName: String(d.roleName || roleObj?.name || '').trim(),
          source,
          state,
          reuseCount,
          model,
          summary,
          promptPreview,
          latestStep,
          elapsedStr,
        };
      });

    if (!merged.length) return '';

    const renderCard = (item) => {
      const isAcp = item.source === 'acp_observed';
      const meta = getSubagentStateMeta(item.state, item.source, false);
      const isRunning = meta.state === 'running';
      const isFailed = meta.state === 'failed';
      const canReuse = !isAcp && !isRunning && Boolean(item.subagentId);
      const bodyText = isRunning
        ? item.latestStep || item.promptPreview || '正在独立上下文中执行子任务…'
        : isFailed
          ? item.summary || item.latestStep || '子代理执行失败，点击查看现场或重试'
          : item.summary || item.promptPreview || '已完成本轮子任务，点击查看完整过程';

      return `
        <div class="ac-sub-card ${meta.cls}" data-sub-card-id="${esc(item.subagentId)}">
          <div class="ac-sub-card-head">
            <span class="ac-sub-card-ico" aria-hidden="true">${AC_ICONS.gitBranch}</span>
            <button type="button" class="ac-sub-card-title" data-enter-subagent="${esc(item.subagentId)}" title="${esc(item.title)}">${esc(item.title)}</button>
            <span class="ac-sub-src-badge ${isAcp ? 'is-acp' : 'is-native'}">${isAcp ? 'ACP' : '原生'}</span>
            ${
              item.reuseCount > 0
                ? `<span class="ac-sub-reuse-pill mono" title="已复用 ${item.reuseCount} 次">复用 ×${item.reuseCount}</span>`
                : ''
            }
            ${
              item.model
                ? `<span class="ac-sub-model-pill mono" title="${esc(item.model)}">${esc(shortModelName(item.model))}</span>`
                : ''
            }
            <span class="ac-sub-state-pill ${meta.cls}">
              ${isRunning ? '<span class="ac-t3-dot is-running" aria-hidden="true"></span>' : ''}
              <span>${esc(meta.label)}${item.elapsedStr && !isRunning ? ` · ${esc(item.elapsedStr)}` : ''}</span>
            </span>
          </div>
          <div class="ac-sub-card-body">${esc(bodyText)}</div>
          <div class="ac-sub-card-actions">
            ${
              item.subagentId
                ? `<button type="button" class="ac-sub-card-btn is-primary" data-enter-subagent="${esc(item.subagentId)}"><span>查看详情</span>${AC_ICONS.externalLink}</button>`
                : ''
            }
            ${
              canReuse
                ? `<button type="button" class="ac-sub-card-btn" data-reuse-subagent="${esc(item.subagentId)}" title="进入子代理并聚焦输入框继续追问">${AC_ICONS.reply}<span>续聊复用</span></button>`
                : ''
            }
            ${
              isRunning && item.subagentId
                ? `<button type="button" class="ac-sub-card-btn is-danger" data-stop-subagent="${esc(item.subagentId)}">${AC_ICONS.stopSquare}<span>停止</span></button>`
                : ''
            }
          </div>
        </div>
      `;
    };

    const cardsHtml = merged.map(renderCard).join('');
    if (merged.length > 1) {
      const doneCount = merged.filter(
        (x) => x.state === 'standby' || x.state === 'readonly' || x.state === 'completed'
      ).length;
      return `
        <div class="ac-sub-group">
          <div class="ac-sub-group-head">
            <span class="ac-sub-group-ico" aria-hidden="true">${AC_ICONS.gitBranch}</span>
            <span class="ac-sub-group-title">子代理协作</span>
            <span class="ac-sub-group-stat mono">${doneCount}/${merged.length} 已完成</span>
          </div>
          <div class="ac-sub-group-list">${cardsHtml}</div>
        </div>
      `;
    }
    return `<div class="ac-sub-single-wrap">${cardsHtml}</div>`;
  }

  function renderSyncedFromSubagentHtml(m) {
    const sf = m?.meta?.syncedFromSubagent;
    if (!sf || typeof sf !== 'object') return '';
    const subId = String(sf.subagentId || '').trim();
    const subName = String(sf.subagentName || sf.roleName || '子代理').trim();
    const reuseCnt = Math.max(0, Number(sf.reuseCount || 0));
    return `
      <div class="ac-sub-synced-banner">
        <span class="ac-sub-synced-ico" aria-hidden="true">${AC_ICONS.gitBranch}</span>
        <span class="ac-sub-synced-txt">来自子代理「<strong>${esc(subName)}</strong>」的同步结论${reuseCnt > 0 ? `<span class="ac-sub-reuse-pill mono">复用 ×${reuseCnt}</span>` : ''}</span>
        ${
          subId
            ? `<button type="button" class="ac-sub-synced-jump" data-enter-subagent="${esc(subId)}">查看原对话 ↗</button>`
            : ''
        }
      </div>
    `;
  }

  function getAgeFoldDividerInfo(div, segMsgs = []) {
    const meta = div?.meta && typeof div.meta === 'object' ? div.meta : {};
    const isAgeFold = Boolean(
      div &&
        (div.routeMode === 'auto_age_fold' ||
          meta.reason === 'age_fold' ||
          meta.autoFold ||
          meta.kind === 'auto_age_fold')
    );
    if (!isAgeFold) {
      return {
        isAgeFold: false,
        dateLabel: '',
        segCount: segMsgs.length > 0 ? segMsgs.length : Number(meta.segmentMessageCount || 0),
        memoryExtractedCount: 0,
        rawSnippet: '',
        summarySnippet: '',
      };
    }

    let dateLabel = String(
      meta.dateLabel || meta.dateKey || meta.date || meta.foldDate || meta.archiveDate || meta.dayKey || ''
    ).trim();
    if (!dateLabel) {
      const segTitleRaw = String(meta.segmentTitle || '').trim();
      if (/^\d{4}-\d{2}-\d{2}/.test(segTitleRaw) || /\d{1,2}\s*月\s*\d{1,2}\s*日/.test(segTitleRaw)) {
        dateLabel = segTitleRaw;
      } else {
        const sampleMsg = segMsgs[0] || segMsgs[segMsgs.length - 1] || div;
        const ts = Date.parse(sampleMsg?.createdAt || '');
        if (Number.isFinite(ts)) {
          const d = new Date(ts);
          dateLabel = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        }
      }
    }
    if (!dateLabel) dateLabel = '历史日期';

    const segCount =
      segMsgs.length > 0
        ? segMsgs.length
        : Number(meta.foldedCount ?? meta.segmentMessageCount ?? meta.messageCount ?? meta.foldedMessageCount ?? 0) || 0;
    const memoryExtractedCount =
      Number(
        meta.memoryExtractedCount ??
          meta.memoriesExtracted ??
          meta.extractedMemories ??
          meta.memoryCount ??
          0
      ) || 0;
    const rawSnippet = String(
      meta.summarySnippet || meta.summary || meta.segmentSummary || meta.excerpt || ''
    )
      .replace(/\s+/g, ' ')
      .trim();
    const summarySnippet = rawSnippet
      ? rawSnippet.length > 36
        ? `${rawSnippet.slice(0, 36)}…`
        : rawSnippet
      : '';

    return {
      isAgeFold: true,
      dateLabel,
      segCount,
      memoryExtractedCount,
      rawSnippet,
      summarySnippet,
    };
  }

  function renderMessageItem(m, rMap) {
    if (m.senderType === 'divider') {
      const ageFold = getAgeFoldDividerInfo(m, []);
      if (ageFold.isAgeFold) {
        return `
          <div class="ac-divider is-age-fold" data-msg-id="${esc(m.id)}">
            <span class="ac-divider-pill is-age-fold">
              <span class="ac-age-fold-label">📅 ${esc(ageFold.dateLabel)} 自动归档</span>
              ${ageFold.segCount > 0 ? `<span class="ac-age-fold-meta mono">${ageFold.segCount} 条消息</span>` : ''}
              ${
                ageFold.memoryExtractedCount > 0
                  ? `<span class="ac-age-fold-mem-badge" title="折叠前已自动提炼并保存至长期记忆">已沉淀 ${ageFold.memoryExtractedCount} 条记忆</span>`
                  : ''
              }
              ${
                ageFold.summarySnippet
                  ? `<span class="ac-age-fold-snippet" title="${esc(ageFold.rawSnippet)}">${esc(ageFold.summarySnippet)}</span>`
                  : ''
              }
              <button type="button" class="ac-divider-undo" data-undo-divider="${esc(m.id)}">撤销分割</button>
            </span>
          </div>
        `;
      }
      return `
        <div class="ac-divider" data-msg-id="${esc(m.id)}">
          <span class="ac-divider-pill">
            <span>✨ ${esc(m.content || '群管家已自动开启新话题')}</span>
            <button type="button" class="ac-divider-undo" data-undo-divider="${esc(m.id)}">撤销分割</button>
          </span>
        </div>
      `;
    }

    const isUser = m.senderType === 'user';
    const curRoom = activeRoom();
    const inAssistant = isAssistantRoom(curRoom) || activeRoomId === ASSISTANT_ROOM_ID;
    const isChiefInAssistant = !isUser && inAssistant && (!m.roleId || m.roleId === 'chief');
    const isAiUnconfigured = Boolean(m.meta?.aiNotConfigured);
    const role = rMap.get(m.roleId) || null;
    const senderName = isUser
      ? '杰'
      : isChiefInAssistant
        ? '小黑'
        : m.roleName || m.senderName || role?.name || m.roleId || 'Agent';
    const hasConcurrentRoomRun =
      activeSubagents.length > 1 || activeSubagents.some((s) => Number(s?.subagentSeq || 1) > 1);
    const isConcurrentSubagentMsg =
      !isUser && (Number(m.subagentSeq || 1) > 1 || Boolean(m.meta?.isConcurrent) || (m.status === 'running' && hasConcurrentRoomRun));
    const subTag = !isUser && Number(m.subagentSeq || 1) > 1
      ? `<span class="ac-pill blue mono">子代理 #${m.subagentSeq}</span>`
      : (!isUser && isConcurrentSubagentMsg && Number(m.subagentSeq || 1) === 1 ? `<span class="ac-pill blue mono">#1</span>` : '');
    const routeBadge = !isUser && !isAiUnconfigured && m.routeMode && ROUTE_MODE_LABELS[m.routeMode]
      ? `<span class="ac-pill ${ROUTE_MODE_LABELS[m.routeMode].cls}" title="${esc(m.routeReason || '')}">${esc(ROUTE_MODE_LABELS[m.routeMode].text)}</span>`
      : '';
    const avatarHtml = isUser
      ? `<div class="ac-sq lg ac-tone-indigo">杰</div>`
      : renderRoleAvatar(role || { id: m.roleId, name: senderName }, 'lg');

    // Multi-quote snapshots (supports replyToSnapshots array + legacy replyToSnapshot / replyQuote)
    const rawQuotes = Array.isArray(m.replyToSnapshots) && m.replyToSnapshots.length
      ? m.replyToSnapshots
      : m.replyToSnapshot
        ? [m.replyToSnapshot]
        : m.replyQuote
          ? [m.replyQuote]
          : [];
    const quoteHtml = rawQuotes.length
      ? `
        <div class="ac-quote-refs-stack">
          ${rawQuotes
            .map((rq) => {
              if (!rq || typeof rq !== 'object') return '';
              const qid = rq.id || rq.messageId || '';
              const qSender = rq.sender || rq.senderName || rq.roleName || '消息';
              const qTime = rq.time ? fmtClock(rq.time) || rq.time : rq.createdAt ? fmtClock(rq.createdAt) : '';
              const qText = rq.excerpt || rq.content || '';
              return `
                <button type="button" class="ac-quote-ref" data-jump-msg="${esc(qid)}">
                  <span class="ac-quote-head">↩ 回复 ${esc(qSender)}${qTime ? ` · ${esc(qTime)}` : ''}</span>
                  <span class="ac-quote-text">${esc(qText)}</span>
                </button>
              `;
            })
            .join('')}
        </div>
      `
      : '';

    // OpenBot-Style Unified Steps Disclosure (suppress pure DSH lifecycle ticks and internal meta traces)
    const stepItems = [];
    let failedSteps = 0;
    let realToolCnt = 0;
    const thinkingText = String(m.thinkingText || '').trim();
    if (!isAiUnconfigured) {
      if (thinkingText) {
        stepItems.push(`
          <div class="ac-step-item">
            <div style="display:flex;align-items:center;gap:6px;font-weight:650;color:var(--indigo-text);"><span>✦</span><span>思考与路由推理</span></div>
            <div>${esc(thinkingText).replace(/\n/g, '<br>')}</div>
          </div>
        `);
      }
      if (Array.isArray(m.traces) && m.traces.length) {
        const meaningfulTraces = m.traces.filter((tr) => !isNonToolTrace(tr));
        for (const tr of meaningfulTraces) {
          realToolCnt += 1;
          if (tr.status === 'error') failedSteps += 1;
          const trToolKey = String(tr.tool || tr.name || '').trim().toLowerCase();
          const stCls = tr.status === 'running' ? 'blue' : tr.status === 'error' ? 'danger' : tr.tool === 'model_switch' ? 'indigo' : 'ok';
          const stText = tr.status === 'running' ? '执行中…' : tr.status === 'error' ? '失败' : tr.tool === 'model_switch' ? '模型切换' : `${fmtElapsed(tr.durationMs) || '完成'}`;
          const trIcon = tr.tool === 'model_switch' ? '⇄' : trToolKey === 'recall_cleared_history' ? '🕰' : '⌘';
          const trDisplayLabel = getTraceDisplayLabel(tr);
          stepItems.push(`
            <div class="ac-step-item">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                <span class="mono" style="font-weight:650;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${trIcon} ${esc(trDisplayLabel)}</span>
                <span class="ac-pill ${stCls} mono">${esc(stText)}</span>
              </div>
              ${tr.args ? `<pre class="ac-code">${esc(tr.args)}</pre>` : ''}
              ${tr.output ? `<pre class="ac-code">${esc(tr.output)}</pre>` : ''}
            </div>
          `);
        }
      }
    }
    let stepsHtml = '';
    if (!isAiUnconfigured && (realToolCnt > 0 || Boolean(thinkingText)) && stepItems.length) {
      const sid = `steps-${m.id}`;
      const isOpen = openTraceIds.has(sid);
      const summary = realToolCnt
        ? `${stepItems.length} 个执行步骤 · ${realToolCnt} 次工具调用`
        : `${stepItems.length} 段思考过程`;
      stepsHtml = `
        <div class="ac-steps-wrap ${isOpen ? 'open' : ''}" data-trace-id="${esc(sid)}">
          <button type="button" class="ac-steps-head" data-toggle-trace="${esc(sid)}">
            <span class="ac-trace-icon ${realToolCnt ? 'tool' : 'think'}">${realToolCnt ? '⌘' : '✦'}</span>
            <span class="ac-steps-summary">${esc(summary)}</span>
            ${failedSteps ? `<span class="ac-pill danger">${failedSteps} 失败</span>` : ''}
            ${m.elapsedMs ? `<span class="mono" style="font-size:10.5px;color:var(--text-muted);">${esc(fmtElapsed(m.elapsedMs))}</span>` : ''}
            <span class="ac-steps-arrow" style="font-size:10.5px;color:var(--text-muted);">${isOpen ? '▾' : '▸'}</span>
          </button>
          <div class="ac-steps-body">
            <div class="ac-steps-inner">
              <div class="ac-steps-timeline">${stepItems.join('')}</div>
            </div>
          </div>
        </div>
      `;
    }

    // EGM Auto-Review Report Card (compatible with reviewCard/egmReview & axes/tracks/checks)
    let egmHtml = '';
    const egm = m.egmReview || m.reviewCard;
    if (egm && typeof egm === 'object') {
      const rawItems = Array.isArray(egm.axes) && egm.axes.length
        ? egm.axes
        : Array.isArray(egm.tracks) && egm.tracks.length
          ? egm.tracks
          : Array.isArray(egm.checks)
            ? egm.checks
            : [];
      const rawVerdict = String(egm.status || egm.verdict || '').toLowerCase();
      const isPass = ['completed', 'passed', 'approved', 'ok'].includes(rawVerdict);
      const isWarn = ['needs_review', 'failed', 'rejected', 'warn', 'error'].includes(rawVerdict);
      const egmBadgeCls = isPass ? 'ok' : isWarn ? 'warn' : 'blue';
      const egmBadgeText = isPass ? '复核通过' : isWarn ? '需关注修订' : '独立审查中…';

      if (rawItems.length || egm.summary) {
        egmHtml = `
          <div class="ac-egm-card">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:700;">
              <span>🔍 自动审核角色（EGM 双路独立复核）</span>
              <span class="ac-pill ${egmBadgeCls}">${egmBadgeText}</span>
            </div>
            ${
              egm.summary
                ? `<div style="font-size:11.5px;color:var(--text-secondary);">${esc(egm.summary)}${egm.consensusScore ? `（一致性 ${Math.round(Number(egm.consensusScore) * 100)}%）` : ''}</div>`
                : ''
            }
            ${rawItems
              .map((rawAx, axIdx) => {
                const ax = typeof rawAx === 'string' ? { title: rawAx, status: 'passed' } : rawAx || {};
                const axSt = String(ax.status || '').toLowerCase();
                const axOk = ['completed', 'passed', 'approved', 'ok'].includes(axSt);
                const axFindings = Array.isArray(ax.findings) ? ax.findings : [];
                const axTitle = ax.title || ax.name || ax.track || ax.id || `复核项 #${axIdx + 1}`;
                const axNote = ax.note || ax.detail || ax.summary || '';
                return `
                  <div class="ac-egm-axis">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                      <strong>${esc(axTitle)}</strong>
                      <span class="ac-pill ${axFindings.length ? 'warn' : axOk ? 'ok' : 'blue'}">${axFindings.length ? `${axFindings.length} 项发现` : axOk ? '无缺陷' : esc(ax.status || '核验中')}</span>
                    </div>
                    ${axNote ? `<div style="font-size:11.5px;color:var(--text-secondary);">${esc(axNote)}</div>` : ''}
                    ${
                      axFindings.length
                        ? axFindings
                            .map(
                              (f) => `
                          <div style="font-size:11.5px;color:var(--text-secondary);">
                            <span class="ac-pill ${f.severity === 'blocker' ? 'danger' : f.severity === 'major' ? 'warn' : 'teal'} mono">${esc(f.severity || 'info')}</span>
                            <span>${esc(f.instruction || f.quote || f.note || '')}</span>
                          </div>
                        `
                            )
                            .join('')
                        : ''
                    }
                  </div>
                `;
              })
              .join('')}
          </div>
        `;
      }
    }

    // DSH Approval Card
    let approvalHtml = '';
    if (m.approval) {
      const ap = m.approval;
      const stCls = ap.state === 'approved' ? 'approved' : ap.state === 'denied' ? 'denied' : '';
      const scopes = Array.isArray(ap.scopes) && ap.scopes.length ? ap.scopes : ['once', 'session', 'all'];
      approvalHtml = `
        <div class="ac-approval-card ${stCls}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:700;">
            <span>${ap.state === 'approved' ? '✅ DSH 业务操作已批准执行' : ap.state === 'denied' ? '⛔ 已拒绝执行' : '🛡️ DSH 业务操作待审批'}</span>
            <span class="ac-msg-model">${esc(ap.tool || 'dsh.task')}</span>
          </div>
          <div style="color:var(--text-secondary);">${esc(ap.desc || ap.summary || '需要你的确认后方可继续执行')}</div>
          ${ap.result ? `<pre class="ac-code">${esc(ap.result)}</pre>` : ''}
          ${
            ap.state === 'pending'
              ? `
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <select class="ac-input ac-compact-select" data-native-select="true" data-approve-scope="${esc(m.id)}" style="width:auto;height:26px;font-size:11.5px;padding:2px 8px;">
                ${scopes
                  .map(
                    (s) =>
                      `<option value="${esc(s)}" ${s === (ap.scope || 'once') ? 'selected' : ''}>${s === 'once' ? '仅本次生效' : s === 'session' ? '本会话 24h 内同类免批' : '全部会话 30 天同类免批'}</option>`
                  )
                  .join('')}
              </select>
              <button type="button" class="ac-btn ok sm" data-approve-btn="${esc(m.id)}" data-approve-digest="${esc(ap.digest || '')}" data-decision="approve">✓ 批准执行</button>
              <button type="button" class="ac-btn danger sm" data-approve-btn="${esc(m.id)}" data-approve-digest="${esc(ap.digest || '')}" data-decision="deny">拒绝</button>
            </div>
          `
              : ''
          }
        </div>
      `;
    }

    const statusPill =
      m.status === 'running' || m.status === 'queued'
        ? `<span class="ac-pill blue"><span class="ac-pulse"></span>${m.status === 'queued' ? '排队中' : '执行中'}</span>`
        : m.status === 'failed' || m.status === 'error'
          ? `<span class="ac-pill danger">失败</span>`
          : m.status === 'expired'
            ? `<span class="ac-pill warn">已过期</span>`
            : m.status === 'cancelled'
              ? `<span class="ac-pill">已中止</span>`
              : '';

    const excerpt = String(m.content || '').replace(/\s+/g, ' ').slice(0, 80);

    const msgUiBlocks =
      Array.isArray(m.meta?.uiBlocks) && m.meta.uiBlocks.length > 0
        ? m.meta.uiBlocks
        : Array.isArray(m.uiBlocks) && m.uiBlocks.length > 0
          ? m.uiBlocks
          : [];
    const hasUiBlocks = !isUser && msgUiBlocks.length > 0;
    const hasExplicitPanelCards = !hasUiBlocks && Array.isArray(m.panelCards) && m.panelCards.length > 0;
    const legacySnap = !isUser && !hasUiBlocks && !hasExplicitPanelCards ? extractLegacyPanelSnapshot(m.content || '') : null;
    const rawDisplayContent = legacySnap ? legacySnap.cleanedContent : m.content;
    const isErrorWithPlaceholder =
      !isUser &&
      ['error', 'failed', 'expired'].includes(m.status) &&
      (!String(rawDisplayContent || '').trim() || /正在思考与执行|正在排队|正在执行/.test(String(rawDisplayContent || '')));
    const errorFallbackText = isErrorWithPlaceholder
      ? String(m.error || m.meta?.error || m.errorMessage || '').trim() ||
        '本次模型调用失败，请点击顶栏切换其他可用模型后重试'
      : '';
    const displayContent = isErrorWithPlaceholder ? '' : rawDisplayContent;
    const effectivePanelCards = hasExplicitPanelCards
      ? m.panelCards
      : legacySnap?.fallbackCards || [];
    const genUiHtml = hasUiBlocks ? renderGenUiBlocksHtml(msgUiBlocks, { compact: false }) : '';
    const panelCardsHtml =
      !hasUiBlocks && !isUser && effectivePanelCards.length
        ? renderPanelCardsHtml(effectivePanelCards, { compact: false })
        : '';

    const effectiveModel = m.modelUsed || m.meta?.acpModel || m.usage?.model || '';
    const effectiveThought = m.thoughtLevel || m.meta?.thoughtLevel || '';
    const switchCount = Array.isArray(m.modelSwitches) ? m.modelSwitches.length : 0;

    const msgHtmlArtifacts = !isUser
      ? Array.isArray(m.meta?.htmlArtifacts)
        ? m.meta.htmlArtifacts
        : Array.isArray(m.htmlArtifacts)
          ? m.htmlArtifacts
          : []
      : [];
    const msgHtmlArtifactIds = new Set(
      msgHtmlArtifacts.map((ha) => String(ha?.id || ha?.artifactId || '').trim()).filter(Boolean)
    );

    const msgAttRaw = [
      ...(Array.isArray(m.meta?.attachments) ? m.meta.attachments : []),
      ...(Array.isArray(m.meta?.artifacts) ? m.meta.artifacts : []),
      ...(Array.isArray(m.attachments) ? m.attachments : []),
    ];
    const seenMsgAtt = new Set();
    const msgAttachments = [];
    for (const item of msgAttRaw) {
      const aid = item?.id || item?.artifactId;
      if (!aid || seenMsgAtt.has(aid) || msgHtmlArtifactIds.has(aid)) continue;
      seenMsgAtt.add(aid);
      msgAttachments.push(item);
    }
    const msgAttachmentsHtml = msgAttachments.length
      ? `
        <div class="ac-msg-attachments">
          ${msgAttachments
            .map((att) => {
              const aid = att.id || att.artifactId;
              const isImg = att.category === 'image' || String(att.mimeType || '').startsWith('image/');
              const url = att.previewUrl || `/api/agent-chat/artifacts/${encodeURIComponent(aid)}/content`;
              const dlUrl = `${url}${url.includes('?') ? '&' : '?'}download=1`;
              const title = att.title || att.filename || att.label || '附件';
              const label = att.label || (isImg ? `🖼️ ${title}` : `📄 ${title}`);
              const sz = fmtBytesMini(att.sizeBytes);
              if (isImg) {
                return `
                  <div class="ac-msg-att-img-card">
                    <button
                      type="button"
                      class="ac-msg-att-thumb-btn"
                      data-chat-lightbox-url="${esc(url)}"
                      data-chat-lightbox-title="${esc(title)}"
                      title="点击查看大图"
                    >
                      <img src="${esc(url)}" alt="${esc(title)}" loading="lazy" />
                    </button>
                    <div class="ac-msg-att-bar">
                      <span class="ac-msg-att-name" title="${esc(title)}">${esc(title)}</span>
                      <button
                        type="button"
                        class="ac-act-btn ac-cite-btn"
                        data-cite-artifact-id="${esc(aid)}"
                        data-cite-artifact-label="${esc(label)}"
                        data-cite-artifact-category="image"
                      >引用</button>
                    </div>
                  </div>
                `;
              }
              return `
                <div class="ac-msg-att-file-card">
                  <span class="ac-msg-att-ic">${AC_ICONS.fileText}</span>
                  <div class="ac-msg-att-info">
                    <a class="ac-msg-att-name" href="${esc(dlUrl)}" download title="${esc(title)}">${esc(title)}</a>
                    ${sz ? `<span class="mono ac-msg-att-sz">${esc(sz)}</span>` : ''}
                  </div>
                  <div class="ac-msg-att-ops">
                    <a class="ac-act-btn" href="${esc(dlUrl)}" download style="text-decoration:none;">下载</a>
                    <button
                      type="button"
                      class="ac-act-btn ac-cite-btn"
                      data-cite-artifact-id="${esc(aid)}"
                      data-cite-artifact-label="${esc(String(title).replace(/^(?:🖼️|📄|📎)\s*/, ''))}"
                      data-cite-artifact-category="${esc(att.category || 'file')}"
                    >引用</button>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `
      : '';

    const replyStyle = !isUser
      ? classifyReplyStyle(m, displayContent || errorFallbackText, role)
      : { kind: 'user', tone: 'user', label: '' };
    const replyStyleCls = !isUser
      ? `ac-reply-style-${replyStyle.kind} is-tone-${replyStyle.tone}`
      : '';
    const isStreamingStatus = !isUser && (m.status === 'running' || m.status === 'queued');
    const isStillRevealing = Boolean(!isUser && revealStates.get(m.id));
    const htmlPreviewCardsHtml =
      !isUser && !isStreamingStatus && !isStillRevealing && (msgHtmlArtifacts.length > 0 || displayContent)
        ? renderHtmlPreviewCardsHtml(m.id, displayContent, msgHtmlArtifacts)
        : '';
    const hasRenderedHtmlPreview = Boolean(htmlPreviewCardsHtml);
    const dotReport =
      !isUser && !isStreamingStatus && !isStillRevealing && !errorFallbackText
        ? resolveDotReport(hasRenderedHtmlPreview ? { ...m, content: stripPreviewableHtmlBlocks(displayContent) } : m)
        : null;
    const dotReportHtml = dotReport ? renderDotReportCardHtml(dotReport, m, { roles }) : '';
    const hasDotReport = Boolean(dotReportHtml);

    const delegatedCardsHtml = renderDelegatedSubagentsHtml(m, rMap, curRoom);
    const syncedSubagentBannerHtml = renderSyncedFromSubagentHtml(m);

    return `
      <div class="ac-msg ${isUser ? 'user' : 'agent'} ${replyStyleCls}${hasDotReport ? ' is-dot-report-msg' : ''}" data-msg-id="${esc(m.id)}" data-reply-style="${esc(replyStyle.kind)}">
        ${avatarHtml}
        <div class="ac-msg-col">
          <div class="ac-msg-meta">
            <span class="ac-msg-name">${esc(senderName)}</span>
            ${subTag}
            ${
              !isUser && !isAiUnconfigured && effectiveModel
                ? (() => {
                    const parsed = parseModelEffortVariant(effectiveModel);
                    const catItem = models.find((x) => x && x.id === effectiveModel) || null;
                    const effList = parsed.effortSuffix
                      ? [parsed.effortSuffix]
                      : resolveModelEfforts(effectiveModel, catItem);
                    const chosenEff = parsed.effortSuffix || effectiveThought;
                    const effLbl = formatThoughtShort(chosenEff);
                    const showEff = Boolean(effLbl) && effList.length > 0;
                    return `<span class="ac-msg-model" title="${esc(effectiveModel)}">${esc(parsed.baseShort)}${showEff ? ` · ${esc(effLbl)}` : ''}</span>`;
                  })()
                : ''
            }
            ${
              !isUser && !isAiUnconfigured && (m.autoModelSelected || m.routingBadge || m.routingMeta)
                ? renderMessageRouteBadgeHtml(m)
                : ''
            }
            ${!isUser && !isAiUnconfigured && switchCount > 0 ? `<span class="ac-pill teal" title="执行过程中动态切换了模型或思考强度">⇄ 切换 ${switchCount} 次</span>` : ''}
            ${routeBadge}
            ${statusPill}
            <span class="mono">${esc(fmtClock(m.createdAt))}</span>
            ${!isUser && m.elapsedMs ? `<span class="mono">⏱ ${esc(fmtElapsed(m.elapsedMs))}</span>` : ''}
            ${!isUser && !isAiUnconfigured && m.tokenEst ? `<span class="mono">~${esc(fmtTokens(m.tokenEst))} tok</span>` : ''}
          </div>
          <div class="ac-msg-bubble ${replyStyleCls}${hasDotReport ? ' has-dot-report' : ''}">
            ${syncedSubagentBannerHtml}
            ${quoteHtml}
            ${stepsHtml}
            ${delegatedCardsHtml}
            ${
              errorFallbackText
                ? `<div class="ac-msg-error-callout">${AC_ICONS.alert}<span>${esc(errorFallbackText)}</span></div>`
                : ''
            }
            ${
              hasDotReport
                ? dotReportHtml
                : (() => {
                const bodyContent = hasRenderedHtmlPreview
                  ? stripPreviewableHtmlBlocks(displayContent)
                  : displayContent;
                const revealSt = !isUser && !hasRenderedHtmlPreview ? revealStates.get(m.id) : null;
                const showThinkingStage =
                  !hasRenderedHtmlPreview &&
                  isStreamingStatus &&
                  !revealSt &&
                  isPlaceholderStreamingText(bodyContent);

                if (showThinkingStage) {
                  const activeTool = (Array.isArray(m.traces) ? m.traces : [])
                    .slice()
                    .reverse()
                    .find((tr) => !isNonToolTrace(tr) && Boolean(String(tr.name || tr.tool || '').trim()));
                  const stageLabel = activeTool
                    ? `正在执行 ${getTraceDisplayLabel(activeTool)}…`
                    : m.status === 'queued'
                      ? '已提交调度，等待执行…'
                      : '正在思考并组织回答…';
                  const parsedStart = Date.parse(m.createdAt || '');
                  const startMs = Number.isFinite(parsedStart) && parsedStart > 0 ? parsedStart : Date.now();
                  return `
                    <div class="ac-thinking-stage" data-thinking-msg="${esc(m.id)}" data-started-at="${esc(String(startMs))}">
                      <div class="ac-thinking-head">
                        <span class="ac-thinking-orb" aria-hidden="true"></span>
                        <span class="ac-thinking-label">${esc(stageLabel)}</span>
                        <span class="ac-thinking-timer mono" data-live-timer="${esc(m.id)}">${esc(fmtLiveThinkingSec(Math.max(0, Date.now() - startMs)))}</span>
                      </div>
                      <div class="ac-thinking-bars" aria-hidden="true"><span></span><span></span></div>
                    </div>
                  `;
                }

                if (revealSt) {
                  const sliceText = revealSt.targetText.slice(0, revealSt.shownLen);
                  const stillGoing = revealSt.isServerStreaming || revealSt.shownLen < revealSt.targetText.length;
                  return `
                    <div class="ac-msg-text ${stillGoing ? 'is-streaming-reveal' : ''}" data-stream-msg-text="${esc(m.id)}">${
                      stillGoing
                        ? renderStreamingMarkdownPreview(sliceText, { roles })
                        : renderMarkdownLite(sliceText, { roles })
                    }</div>
                  `;
                }

                if (!bodyContent) return '';
                const rawStr = String(bodyContent || '');
                const charLen = rawStr.length;
                const lineCount = rawStr ? rawStr.split('\n').length : 0;
                const isLong = !isStreamingStatus && (charLen > 850 || lineCount >= 14);
                if (!isLong) {
                  return `<div class="ac-msg-text ${isStreamingStatus ? 'is-streaming-reveal' : ''}">${
                    isStreamingStatus
                      ? renderStreamingMarkdownPreview(bodyContent, { roles })
                      : renderMarkdownLite(bodyContent, { roles })
                  }</div>`;
                }
                const charLabel =
                  charLen >= 1000
                    ? `${(charLen / 1000).toFixed(1).replace(/\.0$/, '')}k 字`
                    : `${charLen} 字`;
                const metaLabel = lineCount >= 14 ? `约 ${lineCount} 行 · ${charLabel}` : charLabel;
                const isExp = expandedLongMsgIds.has(m.id);
                return `
                  <div class="ac-msg-body-collapsible ${isExp ? 'is-expanded' : 'is-collapsed'}" data-long-msg-wrap="${esc(m.id)}">
                    <div class="ac-msg-text">${renderMarkdownLite(bodyContent, { roles })}</div>
                    <div class="ac-msg-collapse-fade" aria-hidden="true"></div>
                  </div>
                  <div class="ac-msg-collapse-bar ${isExp ? 'is-expanded' : ''}">
                    <button
                      type="button"
                      class="ac-msg-collapse-btn"
                      data-toggle-long-msg="${esc(m.id)}"
                      data-long-meta="${esc(metaLabel)}"
                      aria-expanded="${String(isExp)}"
                    >${isExp ? '收起正文 ⌃' : `展开全文（${esc(metaLabel)}）⌄`}</button>
                  </div>
                `;
              })()
            }
            ${htmlPreviewCardsHtml}
            ${msgAttachmentsHtml}
            ${genUiHtml}
            ${panelCardsHtml}
            ${
              isAiUnconfigured
                ? `
              <div class="ac-unconfigured-cta">
                <button type="button" class="ac-btn primary sm" data-go-ai-config="agent-settings">配置 12 号机 DSH / 角色池 ↗</button>
                <button type="button" class="ac-btn subtle sm" data-go-ai-config="agent-usage">配置模型网关与额度 ↗</button>
              </div>
            `
                : ''
            }
            ${
              m.spawnedChannel
                ? renderSpawnedChannelCardHtml(m.spawnedChannel, roles, {
                    editingKey: editingSpawnCardKey,
                    draftName: editingSpawnDraftName,
                    cardKey: `chat-${m.id}`,
                  })
                : ''
            }
            ${egmHtml}
            ${approvalHtml}
          </div>
          <div class="ac-msg-actions">
            ${(() => {
              const canForkHere = Boolean((inAssistant || isDmRoom(curRoom)) && !isSubagentRoom(curRoom));
              const isInFlight = !isUser && (m.status === 'running' || m.status === 'queued');
              const copyPayload = String(m.content || '');
              const hasCopyable = Boolean(copyPayload.trim());
              if (isUser) {
                return `
                  ${
                    hasCopyable
                      ? `<button type="button" class="ac-act-icon-btn" data-ac-copy="${esc(copyPayload)}" data-ac-copy-msg="已复制问题内容" title="复制" aria-label="复制问题内容">${AC_ICONS.copy}</button>`
                      : ''
                  }
                  <button type="button" class="ac-act-icon-btn" data-edit-user-msg="${esc(m.id)}" title="再次编辑" aria-label="填回输入框再次编辑">${AC_ICONS.pencil}</button>
                  <button type="button" class="ac-act-icon-btn" data-retry-msg="${esc(m.id)}" title="重新回答" aria-label="重新回答此问题">${AC_ICONS.refresh}</button>
                  <button
                    type="button"
                    class="ac-act-icon-btn"
                    data-reply-msg="${esc(m.id)}"
                    data-reply-sender="${esc(senderName)}"
                    data-reply-excerpt="${esc(excerpt)}"
                    data-reply-time="${esc(fmtClock(m.createdAt))}"
                    data-reply-role="${esc(m.roleId || '')}"
                    title="引用回复"
                    aria-label="引用回复"
                  >${AC_ICONS.reply}</button>
                  ${
                    canForkHere
                      ? `<button type="button" class="ac-act-icon-btn" data-fork-msg="${esc(m.id)}" title="从此消息分叉新会话 (Fork)" aria-label="从此消息分叉新会话">${AC_ICONS.gitBranch}</button>`
                      : ''
                  }
                `;
              }
              return `
                ${
                  hasCopyable
                    ? `<button type="button" class="ac-act-icon-btn" data-ac-copy="${esc(copyPayload)}" data-ac-copy-msg="已复制回复内容" title="复制回复" aria-label="复制回复内容">${AC_ICONS.copy}</button>`
                    : ''
                }
                <button
                  type="button"
                  class="ac-act-icon-btn"
                  data-reply-msg="${esc(m.id)}"
                  data-reply-sender="${esc(senderName + (m.subagentSeq > 1 ? ` #${m.subagentSeq}` : ''))}"
                  data-reply-excerpt="${esc(excerpt)}"
                  data-reply-time="${esc(fmtClock(m.createdAt))}"
                  data-reply-role="${esc(m.roleId || '')}"
                  title="引用回复"
                  aria-label="引用回复"
                >${AC_ICONS.reply}</button>
                ${
                  !isInFlight
                    ? `<button type="button" class="ac-act-icon-btn" data-retry-msg="${esc(m.id)}" title="重新回答" aria-label="重新回答">${AC_ICONS.refresh}</button>`
                    : ''
                }
                ${
                  canForkHere && !isInFlight
                    ? `<button type="button" class="ac-act-icon-btn" data-fork-msg="${esc(m.id)}" title="从此回复分叉新会话 (Fork)" aria-label="从此回复分叉新会话">${AC_ICONS.gitBranch}</button>`
                    : ''
                }
                ${
                  revealStates.has(m.id) && revealStates.get(m.id).targetText.length > 180
                    ? `<button type="button" class="ac-act-btn ac-skip-reveal-btn" data-finish-reveal="${esc(m.id)}" title="立即显示全部">${AC_ICONS.zap}<span>立即显示</span></button>`
                    : ''
                }
                ${
                  role &&
                  !inAssistant &&
                  !isDmRoom(curRoom) &&
                  getMentionableRolesForCurrentRoom().some((mr) => mr.id === role.id)
                    ? `<button type="button" class="ac-act-icon-btn" data-insert-at="@${esc(role.name)}" title="@${esc(role.name)}" aria-label="@${esc(role.name)}">${AC_ICONS.atSign}</button>`
                    : ''
                }
                ${
                  isInFlight
                    ? `<button type="button" class="ac-act-btn is-stop" data-cancel-msg="${esc(m.id)}" title="${isConcurrentSubagentMsg ? '停止子代理' : '停止生成'}">${AC_ICONS.stopSquare}<span>${isConcurrentSubagentMsg ? '停止子代理' : '停止生成'}</span></button>`
                    : ''
                }
              `;
            })()}
          </div>
        </div>
      </div>
    `;
  }

  function renderMessageRouteBadgeHtml(m) {
    if (!m) return '';
    const rm = m.routingMeta && typeof m.routingMeta === 'object' ? m.routingMeta : null;
    const isPaidFallback = Boolean(rm?.isPaidFallback);
    const badgeText = String(m.routingBadge || '✦ 自动选型').trim() || '✦ 自动选型';
    const pillTone = isPaidFallback ? 'amber' : 'indigo';
    const tierReasonText = String(m.tierReason || rm?.summary || '').trim();

    let tooltipInner = '';
    if (rm) {
      const tierStr = [rm.tier, rm.tierLabel].filter(Boolean).join(' ');
      const scoreNum = Number(rm.score);
      const scoreStr = rm.score !== undefined && rm.score !== null && rm.score !== '' && Number.isFinite(scoreNum)
        ? `${Math.round(scoreNum)}分`
        : '';
      const headTitle = [tierStr, scoreStr].filter(Boolean).join(' · ') || '智能自动路由';
      const presetLbl = rm.preset ? getRoutingPresetLabel(rm.preset) : '';
      const effortLbl = rm.effort ? (formatThoughtShort(rm.effort) || rm.effort) : '';
      const poolLbl = String(rm.poolLabel || rm.pool || '').trim();
      const intentLbl = String(rm.intentLabel || rm.intent || '').trim();
      const reasonLine = tierReasonText || (intentLbl ? `意图：${intentLbl}` : '');
      const fallbackLine = rm.fallbackUsed
        ? (rm.fallbackFrom
            ? `从 ${rm.fallbackFrom} 自动切至当前模型`
            : '主池受限，已自动切至当前模型')
        : '';

      tooltipInner = `
        <div class="ac-rt-head">
          <span class="ac-rt-title">${esc(headTitle)}</span>
          ${presetLbl ? `<span class="ac-rt-preset">${esc(presetLbl)}</span>` : ''}
        </div>
        <div class="ac-rt-rows">
          ${poolLbl ? `<div class="ac-rt-row"><span class="ac-rt-k">命中池</span><span class="ac-rt-v">${esc(poolLbl)}</span></div>` : ''}
          ${effortLbl ? `<div class="ac-rt-row"><span class="ac-rt-k">思考强度</span><span class="ac-rt-v mono">${esc(effortLbl)}</span></div>` : ''}
          ${reasonLine ? `<div class="ac-rt-row"><span class="ac-rt-k">路由依据</span><span class="ac-rt-v">${esc(reasonLine)}</span></div>` : ''}
          ${fallbackLine ? `<div class="ac-rt-row is-fallback"><span class="ac-rt-k">熔断切换</span><span class="ac-rt-v">${esc(fallbackLine)}</span></div>` : ''}
        </div>
      `;
    } else {
      const fallbackDesc = tierReasonText || '助理根据复杂度与配额动态选型';
      tooltipInner = `
        <div class="ac-rt-head">
          <span class="ac-rt-title">智能自动选型</span>
        </div>
        <div class="ac-rt-simple">${esc(fallbackDesc)}</div>
      `;
    }

    return `
      <span class="ac-route-badge-wrap">
        <span class="ac-pill ${pillTone} ac-route-badge" tabindex="0" aria-label="${esc(badgeText)}">${esc(badgeText)}</span>
        <div class="ac-route-tooltip" role="tooltip">
          ${tooltipInner}
        </div>
      </span>
    `;
  }

  const VALID_EFFORT_KEYS = ['minimal', 'low', 'medium', 'high', 'xhigh'];

  function formatThoughtShort(level) {
    const k = String(level || '').trim().toLowerCase();
    if (k === 'minimal') return 'Minimal';
    if (k === 'low') return 'Low';
    if (k === 'medium') return 'Medium';
    if (k === 'high') return 'High';
    if (k === 'xhigh') return 'XHigh';
    return '';
  }

  function formatThoughtLabel(level) {
    const k = String(level || '').trim().toLowerCase();
    if (!k || k === 'auto') return 'Auto';
    return formatThoughtShort(k) || k;
  }

  function modelNameHasEffortSuffix(shortName) {
    return /-(?:minimal|low|medium|high|xhigh)$/i.test(String(shortName || '').trim());
  }

  function parseModelEffortVariant(rawId) {
    const idStr = String(rawId || '').trim();
    const short = shortModelName(idStr);
    const m = idStr.match(/^(.*?)-(minimal|low|medium|high|xhigh)$/i);
    if (m && m[1]) {
      return {
        baseId: m[1].trim(),
        baseShort: shortModelName(m[1].trim()),
        effortSuffix: m[2].toLowerCase(),
      };
    }
    return {
      baseId: idStr,
      baseShort: short,
      effortSuffix: '',
    };
  }

  function dedupeBaseModels(rawList = []) {
    const out = [];
    const seen = new Map();
    for (const m of Array.isArray(rawList) ? rawList : []) {
      const id = String(m?.id || m || '').trim();
      if (!id) continue;
      const parsed = parseModelEffortVariant(id);
      const key = parsed.baseId.toLowerCase();
      if (!seen.has(key)) {
        const entry = {
          id: parsed.baseId,
          shortName: parsed.baseShort,
          provider: m?.provider || '',
          hasDirectBase: !parsed.effortSuffix,
        };
        seen.set(key, entry);
        out.push(entry);
      } else if (!parsed.effortSuffix) {
        const existing = seen.get(key);
        existing.id = id;
        existing.hasDirectBase = true;
        if (!existing.provider && m?.provider) existing.provider = m.provider;
      }
    }
    return out;
  }

  function fmtContextTokens(n) {
    const num = Math.max(0, Math.round(Number(n || 0)));
    if (num >= 1000000) {
      const m = num / 1000000;
      const s = m >= 10 ? m.toFixed(0) : m.toFixed(1).replace(/\.0$/, '');
      return `${s}m`;
    }
    if (num >= 1000) {
      const k = num / 1000;
      const s = k >= 100 ? k.toFixed(0) : k.toFixed(1).replace(/\.0$/, '');
      return `${s}k`;
    }
    return String(num);
  }

  function resolveRoleContextWindow(roleObj, serverBudget = 0) {
    const info = resolveRoleDisplayModel(roleObj);
    const catItem = models.find((x) => x && x.id === info.raw) || null;
    const catWin = Number(
      catItem?.maxInputTokens ||
        catItem?.contextWindow ||
        catItem?.maxContextTokens ||
        catItem?.contextLength ||
        catItem?.gm?.maxInputTokens ||
        0
    );
    if (catWin >= 8000) return catWin;
    const srvWin = Number(serverBudget || 0);
    if (srvWin >= 32000) return srvWin;
    const low = String(info.raw || '').toLowerCase();
    if (/gemini/.test(low)) return 1000000;
    if (/gpt-5|gpt-6|codex|\bo3\b|\bo4\b/.test(low)) return 400000;
    if (/claude/.test(low)) return 200000;
    if (/deepseek|qwen|glm|kimi/.test(low)) return 128000;
    return 200000;
  }

  function resolveModelEfforts(modelId, catalogItem = null) {
    if (Array.isArray(catalogItem?.efforts)) {
      const seen = new Set();
      const out = [];
      for (const raw of catalogItem.efforts) {
        const k = String(raw || '').trim().toLowerCase();
        if (VALID_EFFORT_KEYS.includes(k) && !seen.has(k)) {
          seen.add(k);
          out.push(k);
        }
      }
      return out;
    }
    const idStr = String(modelId || catalogItem?.id || '').trim().toLowerCase();
    if (!idStr) return ['low', 'medium', 'high'];
    const suffixMatch = idStr.match(/-(minimal|low|medium|high|xhigh)$/);
    if (suffixMatch) return [suffixMatch[1]];
    if (/deepseek-chat|deepseek-flash|deepseek-v3|deepseek-v4|gpt-4o|gpt-4\.1|gpt-4-turbo|gemini-2\.0-flash|gemini-1\.5|qwen-turbo|qwen-plus|glm-4-flash|kimi-k2(?!-thinking)/.test(idStr)) {
      return [];
    }
    if (/deepseek-reasoner|deepseek-r1/.test(idStr)) {
      return ['high'];
    }
    if (/gpt-5|gpt-6|codex|\bo3\b|\bo4\b|o3-|o4-/.test(idStr)) {
      return ['low', 'medium', 'high', 'xhigh'];
    }
    if (/claude|antigravity|gemini-2\.5|gemini-3|gemini-4|thinking|reasoner/.test(idStr)) {
      return ['low', 'medium', 'high'];
    }
    return ['low', 'medium', 'high'];
  }

  function resolveRoleDisplayModel(roleObj) {
    const rawDirect = String(
      roleObj?.effectiveModel || roleObj?.resolvedModel || roleObj?.defaultModel || roleObj?.model || ''
    ).trim();
    const isFallback = !rawDirect || rawDirect === 'dsh-auto';
    const raw = isFallback
      ? String(config?.defaultAcpModel || 'antigravity/gemini-4-neon').trim()
      : rawDirect;
    const parsed = parseModelEffortVariant(raw);
    const catItem = models.find((x) => x && x.id === raw) || null;
    const efforts = parsed.effortSuffix ? [parsed.effortSuffix] : resolveModelEfforts(raw, catItem);
    const rawThought = String(roleObj?.thoughtLevel || roleObj?.effort || 'auto').trim().toLowerCase();
    const thoughtLevel = parsed.effortSuffix
      ? parsed.effortSuffix
      : VALID_EFFORT_KEYS.includes(rawThought)
        ? rawThought
        : 'auto';
    const thoughtShort = formatThoughtShort(thoughtLevel);
    const showThought = Boolean(thoughtShort) && efforts.length > 0;
    return {
      raw,
      baseId: parsed.baseId,
      short: parsed.baseShort,
      effortSuffix: parsed.effortSuffix,
      isAuto: Boolean(roleObj?.autoModel),
      thoughtLevel,
      thoughtShort,
      showThought,
      efforts,
    };
  }

  function renderRoleModelPillInnerHtml(info) {
    if (info.isAuto) {
      return `
        <span class="ac-stage-model-name">✦ Auto</span>
        ${info.showThought ? `<span class="ac-thought-tag">${esc(info.thoughtShort)}</span>` : ''}
        <span class="ac-caret" aria-hidden="true">▾</span>
      `;
    }
    return `
      <span class="mono ac-stage-model-name">${esc(info.short)}</span>
      ${info.showThought ? `<span class="ac-thought-tag">${esc(info.thoughtShort)}</span>` : ''}
      <span class="ac-caret" aria-hidden="true">▾</span>
    `;
  }

  function renderRoleModelPillHtml(roleObj, { compact = false } = {}) {
    const rid = roleObj?.id || 'chief';
    const rName = roleObj?.name || (rid === 'chief' ? '小黑' : rid);
    const info = resolveRoleDisplayModel(roleObj);
    const titleStr = info.isAuto
      ? `智能自动选型${info.showThought ? `（${info.thoughtShort}）` : ''} — 点击切换「${rName}」模型与思考强度`
      : `当前模型：${info.raw}${info.showThought ? `（${info.thoughtShort}）` : ''} — 点击切换「${rName}」模型与思考强度`;
    return `
      <button
        type="button"
        class="ac-stage-model-pill ${compact ? 'is-sm' : ''}"
        data-open-model-picker="${esc(rid)}"
        aria-haspopup="menu"
        aria-expanded="false"
        title="${esc(titleStr)}"
      >
        ${renderRoleModelPillInnerHtml(info)}
      </button>
    `;
  }

  function syncRoleModelPillsInPlace(roleId) {
    const roleObj = roles.find((r) => r.id === roleId) || { id: roleId, name: roleId === 'chief' ? '小黑' : roleId };
    const rName = roleObj?.name || roleId;
    const nextInfo = resolveRoleDisplayModel(roleObj);
    const titleStr = nextInfo.isAuto
      ? `智能自动选型${nextInfo.showThought ? `（${nextInfo.thoughtShort}）` : ''} — 点击切换「${rName}」模型与思考强度`
      : `当前模型：${nextInfo.raw}${nextInfo.showThought ? `（${nextInfo.thoughtShort}）` : ''} — 点击切换「${rName}」模型与思考强度`;
    hostEl.querySelectorAll(`[data-open-model-picker="${CSS.escape(roleId)}"]`).forEach((pill) => {
      pill.innerHTML = renderRoleModelPillInnerHtml(nextInfo);
      pill.setAttribute('title', titleStr);
    });
  }

  function resolveModelProviderMetaShared(m) {
    const rawId = String(m?.id || m || '').trim();
    const slashIdx = rawId.indexOf('/');
    const idPrefix = slashIdx > 0 ? rawId.slice(0, slashIdx).trim().toLowerCase() : '';
    const shortName = slashIdx > 0 ? rawId.slice(slashIdx + 1).trim() : rawId;
    const rawProv = String(m?.provider || m?.gm?.customLlmProvider || '').trim().toLowerCase();
    const probe = idPrefix || rawProv;
    const fullLow = `${probe} ${rawId.toLowerCase()}`;

    const MAP = {
      antigravity: { key: 'antigravity', label: 'Antigravity', color: '#6366f1' },
      opencode: { key: 'opencode', label: 'OpenCode', color: '#0ea5e9' },
      openai: { key: 'openai', label: 'OpenAI / Codex', color: '#10b981' },
      codex: { key: 'openai', label: 'OpenAI / Codex', color: '#10b981' },
      anthropic: { key: 'anthropic', label: 'Anthropic', color: '#d97706' },
      claude: { key: 'anthropic', label: 'Anthropic', color: '#d97706' },
      gemini: { key: 'gemini', label: 'Google Gemini', color: '#3b82f6' },
      google: { key: 'gemini', label: 'Google Gemini', color: '#3b82f6' },
      vertex_ai: { key: 'gemini', label: 'Google Gemini', color: '#3b82f6' },
      deepseek: { key: 'deepseek', label: 'DeepSeek', color: '#06b6d4' },
      qwen: { key: 'qwen', label: 'Qwen', color: '#8b5cf6' },
      dashscope: { key: 'qwen', label: 'Qwen', color: '#8b5cf6' },
      zhipu: { key: 'glm', label: 'GLM', color: '#2563eb' },
      glm: { key: 'glm', label: 'GLM', color: '#2563eb' },
      bigmodel: { key: 'glm', label: 'GLM', color: '#2563eb' },
      moonshot: { key: 'kimi', label: 'Kimi', color: '#ec4899' },
      kimi: { key: 'kimi', label: 'Kimi', color: '#ec4899' },
    };
    if (probe && MAP[probe]) return { ...MAP[probe], shortName };
    if (/antigravity/.test(fullLow)) return { ...MAP.antigravity, shortName };
    if (/opencode/.test(fullLow)) return { ...MAP.opencode, shortName };
    if (/deepseek/.test(fullLow)) return { ...MAP.deepseek, shortName };
    if (/claude|anthropic/.test(fullLow)) return { ...MAP.anthropic, shortName };
    if (/gpt|codex|openai|o1-|o3-|o4-/.test(fullLow)) return { ...MAP.openai, shortName };
    if (/gemini/.test(fullLow)) return { ...MAP.gemini, shortName };
    if (/qwen/.test(fullLow)) return { ...MAP.qwen, shortName };
    if (/glm|zhipu/.test(fullLow)) return { ...MAP.glm, shortName };
    if (/kimi|moonshot/.test(fullLow)) return { ...MAP.kimi, shortName };
    if (probe) return { key: probe, label: probe.charAt(0).toUpperCase() + probe.slice(1), color: '#64748b', shortName };
    return { key: 'other', label: '其他通道', color: '#64748b', shortName };
  }

  function closeModelPickerPopover() {
    if (!activeModelPickerPop) return;
    const { el, anchor, onOutside, onKey, onScroll } = activeModelPickerPop;
    activeModelPickerPop = null;
    if (anchor) anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onScroll);
    if (el && el.parentNode) el.remove();
  }

  async function patchRoleQuickSettings(roleId, body) {
    const roleObj = roles.find((r) => r.id === roleId);
    const path = `/api/agent-chat/roles/${encodeURIComponent(roleId)}`;
    try {
      return await apiPatch(path, body);
    } catch (err) {
      if (err?.status === 404 || err?.status === 405) {
        return await apiPut(path, {
          ...(roleObj || {}),
          ...body,
        });
      }
      throw err;
    }
  }

  async function handleQuickSwitchRoleThought(roleId, thoughtLevel) {
    if (!roleId) return;
    const normLevel = VALID_EFFORT_KEYS.includes(String(thoughtLevel || '').toLowerCase())
      ? String(thoughtLevel).toLowerCase()
      : 'auto';
    const roleObj = roles.find((r) => r.id === roleId);
    const roleName = roleObj?.name || (roleId === 'chief' ? '小黑' : roleId);
    try {
      const res = await patchRoleQuickSettings(roleId, { thoughtLevel: normLevel });
      if (destroyed) return;
      const serverRole = res?.role || null;
      roles = roles.map((r) => {
        if (r.id !== roleId) return r;
        return {
          ...r,
          ...(serverRole || {}),
          thoughtLevel: serverRole?.thoughtLevel || normLevel,
          effort: serverRole?.effort || serverRole?.thoughtLevel || normLevel,
        };
      });
      syncRoleModelPillsInPlace(roleId);
      broadcastChannelsSync('agent-chat');
      if (pageMode === 'chat') {
        const ctxSlot = hostEl.querySelector('#acStageCtxSlot');
        if (ctxSlot) {
          const parts = renderChatWorkspace({ stagePartsOnly: true });
          ctxSlot.innerHTML = parts.stageCtxStripHtml;
          ctxSlot.querySelectorAll('[data-inspect-role-ctx]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const rid = btn.getAttribute('data-inspect-role-ctx') || '';
              const wasCollapsed = inspectorCollapsed;
              inspectRoleId = '';
              rightTab = 'context';
              highlightedCtxRoleId = rid;
              updateRightInspectorInPlace({ animate: !wasCollapsed, scrollRoleCtxId: rid });
              if (wasCollapsed) {
                requestAnimationFrame(() => {
                  inspectorCollapsed = false;
                  const wb = hostEl.querySelector('.ac-workbench');
                  const rightPane = hostEl.querySelector('.ac-pane-right');
                  const toggleBtn = hostEl.querySelector('#acBtnToggleRight');
                  if (wb) wb.classList.remove('inspector-collapsed', 'is-right-collapsed');
                  if (rightPane) rightPane.setAttribute('aria-hidden', 'false');
                  if (toggleBtn) {
                    toggleBtn.classList.remove('is-collapsed');
                    toggleBtn.setAttribute('title', '折叠右侧栏');
                    toggleBtn.setAttribute('aria-label', '折叠右侧栏');
                  }
                });
              }
            });
          });
        }
        if (rightTab === 'members' || rightTab === 'context') {
          updateRightInspectorInPlace({ animate: false });
        }
      }
      toast(`已将「${roleName}」思考强度设为 ${formatThoughtLabel(normLevel)}`, 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '切换思考强度失败', 'danger');
    }
  }

  async function handleQuickSwitchRoleModel(roleId, { modelId = '', autoModel = false, thoughtLevel = undefined, silentToast = false } = {}) {
    if (!roleId) return;
    const roleObj = roles.find((r) => r.id === roleId);
    const roleName = roleObj?.name || (roleId === 'chief' ? '小黑' : roleId);
    const body = autoModel
      ? { autoModel: true, ...(thoughtLevel !== undefined ? { thoughtLevel } : {}) }
      : { defaultModel: modelId, autoModel: false, ...(thoughtLevel !== undefined ? { thoughtLevel } : {}) };
    try {
      const res = await patchRoleQuickSettings(roleId, body);
      if (destroyed) return;
      const serverRole = res?.role || null;
      roles = roles.map((r) => {
        if (r.id !== roleId) return r;
        return {
          ...r,
          ...(serverRole || {}),
          autoModel: serverRole?.autoModel !== undefined ? Boolean(serverRole.autoModel) : Boolean(autoModel),
          defaultModel: autoModel
            ? (serverRole?.defaultModel ?? r.defaultModel ?? '')
            : (serverRole?.defaultModel || modelId),
          effectiveModel: autoModel
            ? (serverRole?.effectiveModel || serverRole?.resolvedModel || r.effectiveModel || config?.defaultAcpModel || '')
            : (serverRole?.effectiveModel || modelId),
          ...(thoughtLevel !== undefined
            ? { thoughtLevel: serverRole?.thoughtLevel || thoughtLevel }
            : {}),
        };
      });
      syncRoleModelPillsInPlace(roleId);
      broadcastChannelsSync('agent-chat');
      if (pageMode === 'chat') {
        const ctxSlot = hostEl.querySelector('#acStageCtxSlot');
        if (ctxSlot) {
          const parts = renderChatWorkspace({ stagePartsOnly: true });
          ctxSlot.innerHTML = parts.stageCtxStripHtml;
          ctxSlot.querySelectorAll('[data-inspect-role-ctx]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const rid = btn.getAttribute('data-inspect-role-ctx') || '';
              const wasCollapsed = inspectorCollapsed;
              inspectRoleId = '';
              rightTab = 'context';
              highlightedCtxRoleId = rid;
              updateRightInspectorInPlace({ animate: !wasCollapsed, scrollRoleCtxId: rid });
              if (wasCollapsed) {
                requestAnimationFrame(() => {
                  inspectorCollapsed = false;
                  const wb = hostEl.querySelector('.ac-workbench');
                  const rightPane = hostEl.querySelector('.ac-pane-right');
                  const toggleBtn = hostEl.querySelector('#acBtnToggleRight');
                  if (wb) wb.classList.remove('inspector-collapsed', 'is-right-collapsed');
                  if (rightPane) rightPane.setAttribute('aria-hidden', 'false');
                  if (toggleBtn) {
                    toggleBtn.classList.remove('is-collapsed');
                    toggleBtn.setAttribute('title', '折叠右侧栏');
                    toggleBtn.setAttribute('aria-label', '折叠右侧栏');
                  }
                });
              }
            });
          });
        }
        if (rightTab === 'members' || rightTab === 'context') {
          updateRightInspectorInPlace({ animate: false });
        }
      }
      if (!silentToast) {
        toast(
          autoModel
            ? `已为「${roleName}」开启智能自动选型`
            : `已将「${roleName}」切换为 ${shortModelName(modelId)}`,
          'ok'
        );
      }
    } catch (err) {
      if (!destroyed) toast(err?.message || '切换角色模型失败', 'danger');
    }
  }

  function openModelPickerPopover(anchorBtn, roleId) {
    if (!anchorBtn || !roleId) return;
    if (activeModelPickerPop && activeModelPickerPop.anchor === anchorBtn) {
      closeModelPickerPopover();
      return;
    }
    closeModelPickerPopover();

    const getRole = () =>
      roles.find((r) => r.id === roleId) || { id: roleId, name: roleId === 'chief' ? '小黑' : roleId };
    const roleName = getRole().name || roleId;

    const disabledSet = new Set(
      (Array.isArray(config?.disabledModelIds) ? config.disabledModelIds : []).map((x) => String(x || '').trim())
    );
    const enabledModels = (Array.isArray(models) ? models : []).filter(
      (m) =>
        m &&
        m.id &&
        m.available !== false &&
        !m.disabled &&
        !m.userDisabled &&
        m.enabled !== false &&
        !m.gm?.blocked &&
        !disabledSet.has(m.id)
    );

    const ORDER = ['antigravity', 'opencode', 'gemini', 'openai', 'anthropic', 'deepseek', 'qwen', 'glm', 'kimi'];
    const groupMap = new Map();
    for (const m of enabledModels) {
      const pm = resolveModelProviderMetaShared(m);
      const parsed = parseModelEffortVariant(m.id);
      if (!groupMap.has(pm.key)) {
        groupMap.set(pm.key, { meta: pm, entryMap: new Map() });
      }
      const grpObj = groupMap.get(pm.key);
      const entryKey = parsed.baseId.toLowerCase();
      if (!grpObj.entryMap.has(entryKey)) {
        grpObj.entryMap.set(entryKey, {
          key: entryKey,
          baseId: parsed.baseId,
          displayName: parsed.baseShort,
          baseDirectId: '',
          variantByEffort: {},
          allIds: new Set(),
          sampleModel: m,
        });
      }
      const ent = grpObj.entryMap.get(entryKey);
      ent.allIds.add(m.id);
      if (parsed.effortSuffix) {
        ent.variantByEffort[parsed.effortSuffix] = m.id;
      } else {
        ent.baseDirectId = m.id;
        ent.sampleModel = m;
      }
    }

    const entryByKey = new Map();
    const groups = Array.from(groupMap.values())
      .map((g) => {
        const entries = Array.from(g.entryMap.values())
          .map((ent) => {
            const variantEffs = VALID_EFFORT_KEYS.filter((k) => Boolean(ent.variantByEffort[k]));
            const isVariantFamily = variantEffs.length > 0;
            const efforts = isVariantFamily
              ? variantEffs
              : resolveModelEfforts(ent.baseDirectId || ent.sampleModel.id, ent.sampleModel);
            const normalized = {
              ...ent,
              isVariantFamily,
              efforts,
            };
            entryByKey.set(ent.key, normalized);
            return normalized;
          })
          .sort((a, b) => a.displayName.localeCompare(b.displayName));
        return { meta: g.meta, entries };
      })
      .sort((a, b) => {
        const ia = ORDER.indexOf(a.meta.key);
        const ib = ORDER.indexOf(b.meta.key);
        if (ia >= 0 && ib >= 0) return ia - ib;
        if (ia >= 0) return -1;
        if (ib >= 0) return 1;
        return a.meta.label.localeCompare(b.meta.label);
      });

    const findEntryForModelId = (rawModelId) => {
      if (!rawModelId) return null;
      const p = parseModelEffortVariant(rawModelId);
      const direct = entryByKey.get(p.baseId.toLowerCase());
      if (direct) return direct;
      for (const ent of entryByKey.values()) {
        if (ent.allIds.has(rawModelId)) return ent;
      }
      return null;
    };

    // Two-level accordion state: ALL providers collapsed by default!
    let expandedProviderKey = '';

    const pop = document.createElement('div');
    pop.id = 'acModelPickerPopover';
    pop.className = 'ac-role-assign-pop ac-model-picker-pop';
    pop.setAttribute('role', 'menu');
    pop.setAttribute('aria-label', `切换 ${roleName} 模型与思考强度`);

    const renderThoughtSectionInner = () => {
      const curInfo = resolveRoleDisplayModel(getRole());
      const activeEntry = !curInfo.isAuto ? findEntryForModelId(curInfo.raw) : null;
      const effs = curInfo.isAuto
        ? ['low', 'medium', 'high']
        : activeEntry
          ? activeEntry.efforts
          : curInfo.efforts;

      if (!effs.length) {
        return `
          <div class="ac-mp-thought-head">
            <span class="ac-mp-thought-lbl">思考强度</span>
            <span class="ac-mp-thought-hint">该模型无独立思考强度档位</span>
          </div>
        `;
      }
      if (effs.length === 1) {
        const only = effs[0];
        return `
          <div class="ac-mp-thought-head">
            <span class="ac-mp-thought-lbl">思考强度</span>
            <span class="ac-pill indigo mono" style="font-size:10.5px;">Fixed: ${esc(formatThoughtShort(only) || only)}</span>
          </div>
        `;
      }

      const includeAuto = curInfo.isAuto || !activeEntry?.isVariantFamily || Boolean(activeEntry?.baseDirectId);
      const segOpts = [
        ...(includeAuto ? [{ key: 'auto', label: 'Auto' }] : []),
        ...effs.map((k) => ({ key: k, label: formatThoughtShort(k) || k })),
      ];
      const activeKey = segOpts.some((o) => o.key === curInfo.thoughtLevel)
        ? curInfo.thoughtLevel
        : segOpts[0]?.key || 'auto';

      return `
        <div class="ac-mp-thought-head">
          <span class="ac-mp-thought-lbl">思考强度</span>
          <span class="mono ac-mp-thought-sub">${esc(curInfo.isAuto ? '自动选型' : curInfo.short)}</span>
        </div>
        <div class="ac-seg ac-mp-thought-seg" role="radiogroup" aria-label="思考强度">
          ${segOpts
            .map(
              (o) => `
            <button
              type="button"
              class="ac-seg-btn ${o.key === activeKey ? 'active' : ''}"
              data-mp-thought="${esc(o.key)}"
              aria-pressed="${String(o.key === activeKey)}"
            >${esc(o.label)}</button>
          `
            )
            .join('')}
        </div>
      `;
    };

    const repositionPop = () => {
      const rect = anchorBtn.getBoundingClientRect();
      const popRect = pop.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const gap = 6;
      let top = rect.bottom + gap;
      let flipUp = false;
      if (top + popRect.height > vh - 12 && rect.top - gap - popRect.height >= 12) {
        top = rect.top - gap - popRect.height;
        flipUp = true;
      }
      if (top + popRect.height > vh - 12) {
        top = Math.max(12, vh - popRect.height - 12);
      }
      let left = rect.left;
      if (left + popRect.width > vw - 12) {
        left = Math.max(12, rect.right - popRect.width);
      }
      pop.style.top = `${Math.max(12, Math.round(top))}px`;
      pop.style.left = `${Math.max(12, Math.round(left))}px`;
      pop.classList.toggle('is-flip-up', flipUp);
    };

    const bindThoughtEvents = () => {
      const sec = pop.querySelector('#acMpThoughtSection');
      if (!sec) return;
      sec.querySelectorAll('[data-mp-thought]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const lvl = btn.getAttribute('data-mp-thought') || 'auto';
          sec.querySelectorAll('[data-mp-thought]').forEach((b) => {
            const on = b === btn;
            b.classList.toggle('active', on);
            b.setAttribute('aria-pressed', String(on));
          });
          const curInfo = resolveRoleDisplayModel(getRole());
          const activeEntry = !curInfo.isAuto ? findEntryForModelId(curInfo.raw) : null;
          if (activeEntry?.isVariantFamily) {
            if (lvl === 'auto' && activeEntry.baseDirectId) {
              await handleQuickSwitchRoleModel(roleId, {
                modelId: activeEntry.baseDirectId,
                autoModel: false,
                thoughtLevel: 'auto',
              });
            } else if (activeEntry.variantByEffort[lvl]) {
              await handleQuickSwitchRoleModel(roleId, {
                modelId: activeEntry.variantByEffort[lvl],
                autoModel: false,
                thoughtLevel: lvl,
              });
            } else {
              await handleQuickSwitchRoleThought(roleId, lvl);
            }
            refreshSelectionBadgesInPlace();
          } else {
            await handleQuickSwitchRoleThought(roleId, lvl);
          }
        });
      });
    };

    const refreshThoughtSectionInPlace = () => {
      const sec = pop.querySelector('#acMpThoughtSection');
      if (!sec) return;
      sec.innerHTML = renderThoughtSectionInner();
      sec.classList.remove('is-refresh');
      void sec.offsetWidth;
      sec.classList.add('is-refresh');
      bindThoughtEvents();
      requestAnimationFrame(repositionPop);
    };

    const refreshSelectionBadgesInPlace = () => {
      const curInfo = resolveRoleDisplayModel(getRole());
      const curProvKey = !curInfo.isAuto ? resolveModelProviderMetaShared(curInfo.raw).key : '';
      const activeEntry = !curInfo.isAuto ? findEntryForModelId(curInfo.raw) : null;
      const autoBtn = pop.querySelector('[data-mp-auto]');
      if (autoBtn) {
        autoBtn.classList.toggle('is-bound', curInfo.isAuto);
        const chk = autoBtn.querySelector('.ac-rap-check');
        if (curInfo.isAuto && !chk) {
          autoBtn.insertAdjacentHTML('beforeend', '<span class="ac-rap-check" aria-hidden="true">✓</span>');
        } else if (!curInfo.isAuto && chk) {
          chk.remove();
        }
      }
      pop.querySelectorAll('[data-mp-prov-group]').forEach((grpEl) => {
        const pk = grpEl.getAttribute('data-mp-prov-group') || '';
        const badge = grpEl.querySelector('.ac-mp-prov-cur');
        if (badge) badge.style.display = pk === curProvKey ? '' : 'none';
      });
      pop.querySelectorAll('[data-mp-entry]').forEach((mBtn) => {
        const ek = mBtn.getAttribute('data-mp-entry') || '';
        const sel = !curInfo.isAuto && activeEntry?.key === ek;
        mBtn.classList.toggle('is-bound', sel);
        const chk = mBtn.querySelector('.ac-rap-check');
        if (sel && !chk) {
          mBtn.insertAdjacentHTML('beforeend', '<span class="ac-rap-check" aria-hidden="true">✓</span>');
        } else if (!sel && chk) {
          chk.remove();
        }
      });
    };

    const curInfoInit = resolveRoleDisplayModel(getRole());
    const curProvKeyInit = !curInfoInit.isAuto ? resolveModelProviderMetaShared(curInfoInit.raw).key : '';
    const activeEntryInit = !curInfoInit.isAuto ? findEntryForModelId(curInfoInit.raw) : null;
    const routingPresetsInit = getRoutingPresetsList();
    const activePresetInit = getEffectiveRoutingPreset();
    const activePresetObjInit = getRoutingPresetMeta(activePresetInit);

    pop.innerHTML = `
      <div class="ac-rap-head">
        <span>切换「${esc(roleName)}」模型</span>
        <button type="button" class="ac-btn subtle sm ac-mp-done-btn" id="acMpDoneBtn">完成</button>
      </div>
      <div class="ac-mp-auto-wrap">
        <button
          type="button"
          class="ac-rap-item ac-mp-auto-item ${curInfoInit.isAuto ? 'is-bound' : ''}"
          role="menuitem"
          data-mp-auto="1"
        >
          <span class="ac-mp-auto-ic" aria-hidden="true">✦</span>
          <span class="ac-rap-info">
            <span class="ac-rap-name">智能自动选型</span>
            <span class="ac-rap-cur">按任务复杂度自动匹配最佳模型</span>
          </span>
          ${curInfoInit.isAuto ? '<span class="ac-rap-check" aria-hidden="true">✓</span>' : ''}
        </button>
        <div class="ac-mp-preset-box" id="acMpPresetBox">
          <div class="ac-seg ac-mp-preset-seg" role="radiogroup" aria-label="自动路由策略">
            ${routingPresetsInit
              .map(
                (p) => `
              <button
                type="button"
                class="ac-seg-btn ${p.id === activePresetInit ? 'active' : ''}"
                data-mp-preset="${esc(p.id)}"
                aria-pressed="${String(p.id === activePresetInit)}"
              >${esc(p.label)}</button>
            `
              )
              .join('')}
          </div>
          <div class="ac-mp-preset-desc" id="acMpPresetDesc">${esc(activePresetObjInit?.shortDesc || '')}</div>
          <div class="ac-mp-preset-tip">支持消息前缀 <span class="mono">/free</span> · <span class="mono">/fast</span> · <span class="mono">/deep</span> · <span class="mono">/max</span></div>
        </div>
      </div>
      <div class="ac-rap-list ac-mp-list">
        ${
          groups.length
            ? groups
                .map((grp) => {
                  const isCurProv = grp.meta.key === curProvKeyInit;
                  return `
                    <div class="ac-mp-prov-group" data-mp-prov-group="${esc(grp.meta.key)}">
                      <button
                        type="button"
                        class="ac-mp-prov-row"
                        data-mp-toggle-prov="${esc(grp.meta.key)}"
                        aria-expanded="false"
                      >
                        <i class="ac-prov-dot" style="background:${esc(grp.meta.color)};"></i>
                        <span class="ac-mp-prov-name">${esc(grp.meta.label)}</span>
                        <span class="ac-mp-prov-cnt mono">${grp.entries.length}</span>
                        <span class="ac-pill indigo ac-mp-prov-cur" style="height:17px;padding:0 5px;font-size:9.5px;${isCurProv ? '' : 'display:none;'}">当前</span>
                        <span class="ac-mp-chevron" aria-hidden="true">›</span>
                      </button>
                      <div class="ac-mp-prov-collapse">
                        <div class="ac-mp-prov-models">
                          ${grp.entries
                            .map((ent) => {
                              const isSelected = !curInfoInit.isAuto && activeEntryInit?.key === ent.key;
                              return `
                                <button
                                  type="button"
                                  class="ac-rap-item ac-mp-model-item ${isSelected ? 'is-bound' : ''}"
                                  role="menuitem"
                                  data-mp-entry="${esc(ent.key)}"
                                >
                                  <span class="ac-rap-info">
                                    <span class="ac-rap-name mono">${esc(ent.displayName)}</span>
                                  </span>
                                  ${isSelected ? '<span class="ac-rap-check" aria-hidden="true">✓</span>' : ''}
                                </button>
                              `;
                            })
                            .join('')}
                        </div>
                      </div>
                    </div>
                  `;
                })
                .join('')
            : `<div class="ac-rap-empty">暂无已启用的可用模型</div>`
        }
      </div>
      <div class="ac-mp-thought-sec" id="acMpThoughtSection">
        ${renderThoughtSectionInner()}
      </div>
    `;

    document.body.appendChild(pop);
    anchorBtn.setAttribute('aria-expanded', 'true');
    repositionPop();
    bindThoughtEvents();

    pop.querySelector('#acMpDoneBtn')?.addEventListener('click', () => closeModelPickerPopover());

    pop.querySelectorAll('[data-mp-toggle-prov]').forEach((pBtn) => {
      pBtn.addEventListener('click', () => {
        const pk = pBtn.getAttribute('data-mp-toggle-prov') || '';
        expandedProviderKey = expandedProviderKey === pk ? '' : pk;
        pop.querySelectorAll('[data-mp-prov-group]').forEach((grpEl) => {
          const isOpen = grpEl.getAttribute('data-mp-prov-group') === expandedProviderKey;
          grpEl.classList.toggle('is-expanded', isOpen);
          grpEl.querySelector('[data-mp-toggle-prov]')?.setAttribute('aria-expanded', String(isOpen));
        });
        setTimeout(repositionPop, 180);
      });
    });

    pop.querySelector('[data-mp-auto]')?.addEventListener('click', async () => {
      await handleQuickSwitchRoleModel(roleId, { autoModel: true });
      refreshSelectionBadgesInPlace();
      refreshThoughtSectionInPlace();
    });

    pop.querySelectorAll('[data-mp-preset]').forEach((pBtn) => {
      pBtn.addEventListener('click', async () => {
        const presetId = pBtn.getAttribute('data-mp-preset') || '';
        if (!presetId) return;
        const presetMeta = getRoutingPresetMeta(presetId);
        pop.querySelectorAll('[data-mp-preset]').forEach((b) => {
          const on = b === pBtn;
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', String(on));
        });
        const descEl = pop.querySelector('#acMpPresetDesc');
        if (descEl) descEl.textContent = presetMeta?.shortDesc || '';
        const ok = await handleSwitchAutoRoutingPreset(presetId, { refreshUsage: false });
        if (ok && !resolveRoleDisplayModel(getRole()).isAuto) {
          await handleQuickSwitchRoleModel(roleId, { autoModel: true, silentToast: true });
        }
        refreshSelectionBadgesInPlace();
        refreshThoughtSectionInPlace();
        requestAnimationFrame(repositionPop);
      });
    });

    pop.querySelectorAll('[data-mp-entry]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ek = btn.getAttribute('data-mp-entry') || '';
        const ent = entryByKey.get(ek);
        if (!ent) return;
        const curThought = resolveRoleDisplayModel(getRole()).thoughtLevel;
        if (ent.isVariantFamily) {
          // Pick matching variant if role's current effort exists, else prefer medium -> high -> low -> first
          const preferredOrder = [curThought, 'medium', 'high', 'low', 'xhigh', 'minimal'];
          const chosenEff =
            preferredOrder.find((k) => k && ent.variantByEffort[k]) ||
            ent.efforts[0] ||
            '';
          const chosenId = (chosenEff && ent.variantByEffort[chosenEff]) || ent.baseDirectId || ent.sampleModel.id;
          await handleQuickSwitchRoleModel(roleId, {
            modelId: chosenId,
            autoModel: false,
            ...(chosenEff ? { thoughtLevel: chosenEff } : {}),
          });
        } else {
          const mid = ent.baseDirectId || ent.sampleModel.id;
          const newEffs = ent.efforts;
          let nextThought;
          if (newEffs.length === 0) {
            nextThought = 'auto';
          } else if (newEffs.length === 1) {
            nextThought = newEffs[0];
          } else if (curThought !== 'auto' && !newEffs.includes(curThought)) {
            nextThought = 'auto';
          }
          await handleQuickSwitchRoleModel(roleId, {
            modelId: mid,
            autoModel: false,
            ...(nextThought !== undefined ? { thoughtLevel: nextThought } : {}),
          });
        }
        refreshSelectionBadgesInPlace();
        refreshThoughtSectionInPlace();
      });
    });

    const onOutside = (ev) => {
      if (!pop.contains(ev.target) && !anchorBtn.contains(ev.target)) {
        closeModelPickerPopover();
      }
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') closeModelPickerPopover();
    };
    const onScroll = (ev) => {
      if (ev?.target && pop.contains(ev.target)) return;
      closeModelPickerPopover();
    };
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    activeModelPickerPop = { el: pop, anchor: anchorBtn, onOutside, onKey, onScroll };
  }

  function renderQuoteBarHtml() {
    if (!Array.isArray(replyToMessages) || replyToMessages.length === 0) return '';
    const multi = replyToMessages.length >= 2;
    return `
      <div class="ac-quote-bar ac-multi-quote-bar">
        ${
          multi
            ? `
          <div class="ac-quote-bar-head">
            <span class="ac-quote-bar-count">↩ 已引用 ${replyToMessages.length} 条消息</span>
            <button type="button" class="ac-btn subtle sm ac-quote-clear-btn" id="acClearAllQuotes">清空</button>
          </div>
        `
            : ''
        }
        <div class="ac-quote-chips-list">
          ${replyToMessages
            .map(
              (q) => `
            <div class="ac-quote-chip">
              <span class="ac-quote-chip-body">
                <strong>${esc(q.sender || '消息')}：</strong>
                <span>${esc(q.excerpt || '')}</span>
              </span>
              <button
                type="button"
                class="ac-quote-chip-rm"
                data-remove-quote-id="${esc(q.id)}"
                title="移除此引用"
                aria-label="移除此引用"
              >×</button>
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    `;
  }

  function bindQuoteBarEvents(scopeEl) {
    if (!scopeEl) return;
    scopeEl.querySelector('#acClearAllQuotes')?.addEventListener('click', () => {
      replyToMessages = [];
      syncComposerQuoteBarInPlace();
    });
    scopeEl.querySelectorAll('[data-remove-quote-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const qid = btn.getAttribute('data-remove-quote-id') || '';
        replyToMessages = replyToMessages.filter((q) => q.id !== qid);
        syncComposerQuoteBarInPlace();
      });
    });
  }

  function renderComposerAttachTrayHtml() {
    if (!composerAttachments.length) return '';
    return `
      <div class="ac-composer-att-tray">
        ${composerAttachments
          .map((att) => {
            const url = att.previewUrl || `/api/agent-chat/artifacts/${encodeURIComponent(att.id)}/content`;
            const title = att.title || '图片';
            return `
              <div class="ac-composer-att-thumb" title="${esc(title)}">
                <button
                  type="button"
                  class="ac-composer-att-img-btn"
                  data-chat-lightbox-url="${esc(url)}"
                  data-chat-lightbox-title="${esc(title)}"
                  title="点击查看大图：${esc(title)}"
                >
                  <img src="${esc(url)}" alt="${esc(title)}" />
                </button>
                <button
                  type="button"
                  class="ac-composer-att-rm"
                  data-remove-composer-att="${esc(att.id)}"
                  title="移除图片"
                  aria-label="移除图片"
                >✕</button>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function bindComposerAttachTrayEvents(scopeEl) {
    if (!scopeEl) return;
    scopeEl.querySelectorAll('[data-remove-composer-att]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const aid = btn.getAttribute('data-remove-composer-att') || '';
        composerAttachments = composerAttachments.filter((x) => x.id !== aid);
        syncComposerAttachTrayInPlace();
      });
    });
    scopeEl.querySelectorAll('[data-chat-lightbox-url]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const url = btn.getAttribute('data-chat-lightbox-url') || '';
        const title = btn.getAttribute('data-chat-lightbox-title') || '图片预览';
        if (url) openChatLightbox(url, title);
      });
    });
  }

  function syncComposerAttachTrayInPlace() {
    const slot = hostEl.querySelector('#acComposerAttachSlot');
    if (!slot) return;
    slot.innerHTML = renderComposerAttachTrayHtml();
    bindComposerAttachTrayEvents(slot);
  }

  function syncComposerQuoteBarInPlace() {
    const slot = hostEl.querySelector('#acQuoteSlot');
    if (!slot) return;
    slot.innerHTML = renderQuoteBarHtml();
    bindQuoteBarEvents(slot);
  }

  function syncComposerUiInPlace() {
    const sendBtn = hostEl.querySelector('#acBtnSend');
    if (sendBtn) {
      const curRm = activeRoom();
      const inSub = isSubagentRoom(curRm);
      const isSubRun = Boolean(inSub && curRm?.subagentState === 'running');
      sendBtn.disabled = Boolean(sending || isSubRun);
      sendBtn.innerHTML = `<span>${sending ? '派发中…' : isSubRun ? '运行中…' : inSub ? '追问' : '发送'}</span>${sending || isSubRun ? '' : AC_ICONS.send}`;
    }
  }

  function computeStreamSignature() {
    const msgSig = messages
      .map((m) => {
        const sc = m.spawnedChannel;
        const scPart = sc ? `${sc.roomId}:${sc.name}:${sc.runningCount}:${sc.messageCount}:${sc.exists}` : '';
        const delSubPart = Array.isArray(m.meta?.delegatedSubagents)
          ? m.meta.delegatedSubagents
              .map((d) => {
                const live = d?.subagentId ? getSubagentById(d.subagentId) : null;
                return `${d?.subagentId || ''}:${live?.subagentState || d?.state || ''}:${live?.reuseCount ?? d?.reuseCount ?? 0}:${String(live?.subagentSummary || d?.summary || '').length}`;
              })
              .join(';')
          : '';
        const syncSubPart = m.meta?.syncedFromSubagent?.subagentId || '';
        const qLen = Array.isArray(m.replyToSnapshots) ? m.replyToSnapshots.length : m.replyToSnapshot || m.replyQuote ? 1 : 0;
        return [
          m.id,
          m.status || '',
          m.updatedAt || '',
          String(m.content || '').length,
          String(m.thinkingText || '').length,
          String(m.error || m.meta?.error || ''),
          m.modelUsed || m.meta?.acpModel || '',
          m.thoughtLevel || '',
          Array.isArray(m.traces) ? m.traces.length : 0,
          Array.isArray(m.traces) ? m.traces.map((t) => `${t.status || ''}:${String(t.output || '').length}`).join(',') : '',
          m.approval?.state || '',
          Array.isArray(m.meta?.uiBlocks) ? m.meta.uiBlocks.length : 0,
          m.meta?.dotReport ? `${m.meta.dotReport.kind || ''}:${m.meta.dotReport.title || ''}:${m.meta.dotReport.occurrenceCount || 1}` : '',
          scPart,
          delSubPart,
          syncSubPart,
          qLen,
        ].join('|');
      })
      .join('~');
    const traceOpenSig = Array.from(openTraceIds).sort().join(',');
    const segOpenSig = Array.from(expandedSegmentIds).sort().join(',');
    const visSegCount = getRoomVisibleSegmentCount(activeRoomId);
    const visLim = getRoomVisibleHistoryLimit(activeRoomId);
    return `${activeRoomId}#${messages.length}#lim=${visLim}#segVis=${visSegCount}#seg=${segOpenSig}#${traceOpenSig}#${editingSpawnCardKey}#${msgSig}`;
  }

  function addReplyQuoteInPlace(quoteObj) {
    if (!quoteObj || !quoteObj.id) return;
    const existIdx = replyToMessages.findIndex((q) => q.id === quoteObj.id);
    if (existIdx >= 0) {
      const existing = replyToMessages[existIdx];
      replyToMessages = [existing, ...replyToMessages.filter((_, i) => i !== existIdx)];
      syncComposerQuoteBarInPlace();
      toast('已在引用列表中，已为你置顶', 'info');
      hostEl.querySelector('#acComposer')?.focus();
      return;
    }
    if (replyToMessages.length >= 10) {
      toast('最多同时引用 10 条消息', 'warn');
      return;
    }
    replyToMessages = [...replyToMessages, quoteObj];
    syncComposerQuoteBarInPlace();
    hostEl.querySelector('#acComposer')?.focus();
  }

  function renderChatWorkspace({ rightOnly = false, stagePartsOnly = false } = {}) {
    const room = activeRoom();
    const rMap = roleMap();
    const inSubagent = isSubagentRoom(room);
    const parentRoom = inSubagent ? getEffectiveParentRoom(room) : null;
    const inAssistant = !inSubagent && (isAssistantRoom(room) || activeRoomId === ASSISTANT_ROOM_ID);
    const inDm = !inSubagent && isDmRoom(room);
    const parentInAssistant = inSubagent && (!parentRoom || isAssistantRoom(parentRoom) || parentRoom.id === ASSISTANT_ROOM_ID);
    const parentInDm = inSubagent && Boolean(parentRoom && isDmRoom(parentRoom));
    ensureValidRightTabForRoom(room);
    const isSpawned = !inSubagent && isSpawnedChannel(room);
    const isHeaderEditing = !inSubagent && !inAssistant && !inDm && Boolean(room?.id && editingHeaderRoomId === room.id);

    const dmSourceRoom = inDm ? room : parentInDm ? parentRoom : null;
    const dmRoleId = dmSourceRoom
      ? dmSourceRoom.dmRoleId ||
        dmSourceRoom.targetRoleId ||
        dmSourceRoom.defaultRoleId ||
        (Array.isArray(dmSourceRoom.members) && dmSourceRoom.members.length === 1 ? dmSourceRoom.members[0] : '') ||
        (String(dmSourceRoom.id || '').startsWith('room-dm-') ? String(dmSourceRoom.id).slice('room-dm-'.length) : '')
      : '';
    const dmRole = dmSourceRoom
      ? rMap.get(dmRoleId) || {
          id: dmRoleId || 'chief',
          name: String(dmSourceRoom.name || dmRoleId || '角色').replace(/^💬\s*/, '').replace(/\s*·\s*私聊$/, ''),
          avatar: dmRoleId || 'custom',
        }
      : null;

    const subRoleId = inSubagent
      ? String(
          room?.defaultRoleId ||
            room?.dmRoleId ||
            (Array.isArray(room?.members) && room.members.length ? room.members[0] : '') ||
            'researcher'
        ).trim()
      : '';
    const subRole = inSubagent
      ? rMap.get(subRoleId) || {
          id: subRoleId || 'researcher',
          name: room?.name || subRoleId || '子代理',
          avatar: subRoleId || 'researcher',
        }
      : null;

    const chiefRole = rMap.get('chief') || roles.find((r) => r?.isSteward) || roles[0] || null;
    const roomMembers = inSubagent
      ? subRole
        ? [subRole]
        : []
      : inAssistant
        ? chiefRole
          ? [chiefRole]
          : []
        : inDm
          ? dmRole
            ? [dmRole]
            : []
          : (room?.members || []).map((id) => rMap.get(id)).filter(Boolean);
    const defaultRole = inSubagent ? subRole : inDm ? dmRole : rMap.get(room?.lastActiveRoleId || room?.defaultRoleId);

    const hasConcurrentSubagents =
      activeSubagents.length > 1 || activeSubagents.some((s) => Number(s?.subagentSeq || 1) > 1);
    const subagentBarHtml = hasConcurrentSubagents
      ? `
        <div class="ac-subagent-bar">
          <span style="font-size:11px;font-weight:700;color:var(--accent-text);">并发子代理 (${activeSubagents.length})：</span>
          ${activeSubagents
            .map(
              (s) => `
            <span class="ac-subagent-chip">
              <span class="ac-pulse"></span>
              ${renderRoleAvatar(rMap.get(s.roleId) || { id: s.roleId, name: s.roleName || s.senderName }, 'xs')}
              <span>${esc(s.roleName || s.senderName || s.roleId)} #${esc(String(s.subagentSeq || 1))}</span>
              <span class="mono" style="opacity:0.8;">${esc(fmtElapsed(s.elapsedMs) || '执行中')}</span>
              <button type="button" class="ac-divider-undo" data-cancel-msg="${esc(s.messageId || s.msgId || '')}" title="中止该子代理">✕</button>
            </span>
          `
            )
            .join('')}
        </div>
      `
      : '';

    // Build per-role tasks & completed results for the upgraded right inspector
    const stripMdExcerpt = (raw, maxLen = 120) => {
      const plain = String(raw || '')
        .replace(/```[\s\S]*?```/g, ' [代码片段] ')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/^#+\s*/gm, '')
        .replace(/\s+/g, ' ')
        .trim();
      return plain.length > maxLen ? `${plain.slice(0, maxLen)}…` : plain;
    };

    const inspectorTasks = [];
    const seenTaskMsgIds = new Set();
    for (let i = 0; i < messages.length; i += 1) {
      const m = messages[i];
      if (!m || m.senderType !== 'agent' || m.meta?.aiNotConfigured) continue;
      seenTaskMsgIds.add(m.id);

      let goal = String(m.replyQuote?.excerpt || '').trim();
      if (!goal) {
        for (let j = i - 1; j >= 0; j -= 1) {
          if (messages[j]?.senderType === 'user' && messages[j]?.content) {
            goal = stripMdExcerpt(messages[j].content, 68);
            break;
          }
        }
      }
      if (!goal) goal = stripMdExcerpt(m.content || '角色协同执行任务', 68);

      const isSpawnRun = Number(m.spawnedChannel?.runningCount || 0) > 0;
      const isRun = m.status === 'running' || m.status === 'queued' || isSpawnRun;
      const isPending = m.status === 'approval_required' || m.approval?.state === 'pending';
      const isFailed = m.status === 'failed';
      const isCancelled = m.status === 'cancelled';
      const isDone = !isRun && !isPending && !isFailed && !isCancelled;

      const roleObj = rMap.get(m.roleId) || { id: m.roleId || 'chief', name: m.roleName || m.senderName || 'Agent' };
      const isChiefInAssistant = inAssistant && (!m.roleId || m.roleId === 'chief');
      const roleDisplay = isChiefInAssistant ? '小黑' : m.roleName || m.senderName || roleObj.name || m.roleId || 'Agent';

      const ts = Date.parse(m.updatedAt || m.createdAt || '') || i;
      const priority = isRun ? 0 : isPending ? 1 : 2;
      inspectorTasks.push({
        id: m.id,
        msg: m,
        role: roleObj,
        roleDisplay,
        isChiefInAssistant,
        goal,
        isRun,
        isPending,
        isFailed,
        isCancelled,
        isDone,
        priority,
        ts,
      });
    }

    for (const s of activeSubagents) {
      const sid = s.messageId || s.msgId || '';
      if (sid && seenTaskMsgIds.has(sid)) continue;
      const roleObj = rMap.get(s.roleId) || { id: s.roleId || 'chief', name: s.roleName || s.senderName || 'Agent' };
      const isChiefInAssistant = inAssistant && (!s.roleId || s.roleId === 'chief');
      inspectorTasks.push({
        id: sid || `sub-${s.roleId}-${s.subagentSeq || 1}`,
        msg: {
          id: sid,
          roleId: s.roleId,
          subagentSeq: s.subagentSeq || 1,
          status: 'running',
          modelUsed: s.model || '',
          elapsedMs: s.elapsedMs || 0,
          createdAt: s.startedAt || '',
        },
        role: roleObj,
        roleDisplay: isChiefInAssistant ? '小黑' : s.roleName || s.senderName || roleObj.name || s.roleId || 'Agent',
        isChiefInAssistant,
        goal: s.goal || '子代理正在并行执行中…',
        isRun: true,
        isPending: false,
        isFailed: false,
        isCancelled: false,
        isDone: false,
        priority: 0,
        ts: Date.now(),
      });
    }

    inspectorTasks.sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : b.ts - a.ts));

    const taskSummary = {
      running: inspectorTasks.filter((t) => t.isRun).length,
      pending: inspectorTasks.filter((t) => t.isPending).length,
      completed: inspectorTasks.filter((t) => t.isDone).length,
      total: inspectorTasks.length,
    };
    taskSummary.pct = taskSummary.total > 0 ? Math.round((taskSummary.completed / taskSummary.total) * 100) : 0;

    const completedResults = messages
      .filter(
        (m) =>
          m &&
          m.senderType === 'agent' &&
          m.status === 'completed' &&
          !m.meta?.aiNotConfigured &&
          (String(m.content || '').trim() || (Array.isArray(m.panelCards) && m.panelCards.length > 0))
      )
      .slice()
      .reverse()
      .slice(0, 12);

    const currentRoomArtifacts = [];
    const seenCurrentArtIds = new Set();
    for (const a of [...roomArtifacts, ...artifacts]) {
      if (!a?.id || seenCurrentArtIds.has(a.id)) continue;
      if (!activeRoomId || a.roomId !== activeRoomId) continue;
      if (a.roomDisbanded) continue;
      seenCurrentArtIds.add(a.id);
      currentRoomArtifacts.push(a);
    }

    const deliverableTotal = currentRoomArtifacts.length;

    // Compute channel context & prompt cache telemetry once for both 'tasks' and 'context' tabs
    const ctxPct = Math.min(100, Math.max(0, Number(contextStats?.pct || 0)));
    const ctxRingCls = ctxPct >= 85 ? 'danger' : ctxPct >= 65 ? 'warn' : '';
    const ctxRingC = 2 * Math.PI * 6;
    const ctxRingOff = ctxRingC * (1 - ctxPct / 100);
    const usedTok = Number(contextStats?.usedTokens || 0);
    const budgetTok = Number(contextStats?.budgetTokens || 4000);
    const sysTok = Math.min(usedTok, 420);
    const memTok = Math.min(Math.max(0, usedTok - sysTok), contextStats?.dividerMsgId ? 240 : 120);
    const toolTok = Math.min(Math.max(0, usedTok - sysTok - memTok), Math.round(usedTok * 0.22));
    const msgTok = Math.max(0, usedTok - sysTok - memTok - toolTok);
    const freeTok = Math.max(0, budgetTok - usedTok);

    let chCachedTok = 0;
    let chInputTok = 0;
    let chDirectRate = null;
    for (const m of messages) {
      if (!m || m.senderType !== 'agent') continue;
      const u = m.usage || m.meta?.usage || null;
      const cTok = Number(
        u?.cachedTokens ??
          u?.cacheReadTokens ??
          u?.cache_read_input_tokens ??
          u?.prompt_tokens_details?.cached_tokens ??
          m.cacheReadTokens ??
          m.cachedTokens ??
          0
      );
      const iTok = Number(
        u?.inputTokens ??
          u?.promptTokens ??
          u?.input_tokens ??
          u?.prompt_tokens ??
          m.inputTokens ??
          0
      );
      if (Number.isFinite(cTok) && cTok > 0) chCachedTok += cTok;
      if (Number.isFinite(iTok) && iTok > 0) chInputTok += iTok;
      if (u?.cacheHitRate !== undefined && u?.cacheHitRate !== null) {
        const parsedR = hitRatePct(u.cacheHitRate);
        if (parsedR !== null) chDirectRate = parsedR;
      }
    }
    const summaryRateRaw =
      room?.usageSummary?.cacheHitRate ??
      contextStats?.usageSummary?.cacheHitRate ??
      contextStats?.cacheHitRate ??
      null;
    const summarySavedTok = Number(
      room?.usageSummary?.cachedTokens ??
        room?.usageSummary?.cacheReadTokens ??
        contextStats?.usageSummary?.cachedTokens ??
        0
    );
    if (chCachedTok === 0 && summarySavedTok > 0) chCachedTok = summarySavedTok;

    let cachePctVal = null;
    if (chInputTok > 0 && chCachedTok >= 0 && (chCachedTok > 0 || chDirectRate !== null)) {
      cachePctVal = Math.min(100, (chCachedTok / Math.max(chInputTok, chCachedTok)) * 100);
    } else if (summaryRateRaw !== null && summaryRateRaw !== undefined) {
      cachePctVal = hitRatePct(summaryRateRaw);
    } else if (chDirectRate !== null) {
      cachePctVal = chDirectRate;
    }

    const hasCacheMetrics = cachePctVal !== null;
    const cachePctDisp = hasCacheMetrics ? `${cachePctVal.toFixed(1)}%` : '—';
    const cacheBarWidth = hasCacheMetrics ? Math.max(4, Math.min(100, Math.round(cachePctVal))) : 0;
    const cacheSubText =
      hasCacheMetrics && chCachedTok > 0
        ? `已省 ${fmtTokens(chCachedTok)} tok`
        : hasCacheMetrics
          ? '命中前缀缓存'
          : '前缀缓存就绪';

    // Extract real decomposed TodoList items (strictly NO low-level tool traces!)
    const normalizeTodoStatus = (raw) => {
      const s = String(raw || '').trim().toLowerCase();
      if (['done', 'completed', 'complete', 'finished', 'passed', 'ok'].includes(s)) return 'done';
      if (['in_progress', 'in-progress', 'running', 'doing', 'active', 'working'].includes(s)) return 'in_progress';
      if (['blocked', 'failed', 'error', 'cancelled', 'canceled'].includes(s)) return 'blocked';
      return 'todo';
    };

    const todoMap = new Map();
    const ingestTodoList = (rawList, fallbackMsg = null, persisted = false) => {
      if (!Array.isArray(rawList)) return;
      rawList.forEach((raw, idx) => {
        if (!raw) return;
        const item = typeof raw === 'string' ? { title: raw, status: 'todo' } : raw;
        const title = String(item.title || item.content || item.text || item.label || '').trim();
        if (!title) return;
        const id = String(item.id || `${fallbackMsg?.id || 'room'}-todo-${idx}`).trim();
        const status = normalizeTodoStatus(item.status || (item.done ? 'done' : 'todo'));
        const roleId = String(item.roleId || item.assigneeRoleId || fallbackMsg?.roleId || '').trim();
        const roleObj = roleId ? rMap.get(roleId) : null;
        const assignee = String(item.assigneeName || item.roleName || item.assignee || roleObj?.name || '').trim();
        todoMap.set(id, {
          id,
          title,
          status,
          assignee,
          roleId,
          roleObj,
          persisted: persisted || Boolean(item.id && !String(item.id).includes('-todo-')),
          msgId: String(item.messageId || item.msgId || fallbackMsg?.id || ''),
        });
      });
    };

    if (roomTodos.length) {
      ingestTodoList(roomTodos, null, true);
    } else {
      ingestTodoList(room?.todos, null, true);
      ingestTodoList(room?.meta?.todos, null, false);
      ingestTodoList(contextStats?.todos, null, false);
      for (const m of messages) {
        if (!m || m.meta?.aiNotConfigured) continue;
        if (Array.isArray(m.todos)) ingestTodoList(m.todos, m, false);
        if (Array.isArray(m.meta?.todos)) ingestTodoList(m.meta.todos, m, false);
      }
    }

    const decomposedTodos = Array.from(todoMap.values());
    const todoSummary = {
      total: decomposedTodos.length,
      done: decomposedTodos.filter((t) => t.status === 'done').length,
      inProgress: decomposedTodos.filter((t) => t.status === 'in_progress').length,
      blocked: decomposedTodos.filter((t) => t.status === 'blocked').length,
    };
    todoSummary.pct = todoSummary.total > 0 ? Math.round((todoSummary.done / todoSummary.total) * 100) : 0;

    let rightHtml = '';
    if (rightTab === 'tasks') {
      const todoQuickAddHtml = `
        <div class="ac-todo-quick-row">
          <input
            type="text"
            class="ac-input ac-todo-quick-input"
            id="acTodoQuickInput"
            name="homenet_todo_quick_add"
            autocomplete="off"
            value="${esc(todoQuickDraft)}"
            placeholder="＋ 添加任务，Enter 保存…"
            aria-label="快速添加任务"
          />
        </div>
      `;

      const todoListBodyHtml = decomposedTodos.length
        ? `
          <div class="ac-task-summary ac-todo-summary">
            <div class="ac-task-prog-head">
              <span style="font-weight:700;color:var(--text-primary);">任务清单</span>
              <span class="mono">已完成 <strong>${todoSummary.done}</strong> / ${todoSummary.total} (${todoSummary.pct}%)</span>
            </div>
            <div class="ac-task-progress-track">
              <div class="ac-task-progress-fill ${todoSummary.inProgress > 0 ? 'is-pulsing' : ''}" style="width:${todoSummary.pct}%;"></div>
            </div>
          </div>
          ${todoQuickAddHtml}
          <div class="ac-todo-list">
            ${decomposedTodos
              .map((td) => {
                const isDone = td.status === 'done';
                const icon =
                  isDone
                    ? '✓'
                    : td.status === 'in_progress'
                      ? '●'
                      : td.status === 'blocked'
                        ? '✕'
                        : '';
                const stPill =
                  isDone
                    ? `<span class="ac-pill ok">已完成</span>`
                    : td.status === 'in_progress'
                      ? `<span class="ac-pill blue">进行中</span>`
                      : td.status === 'blocked'
                        ? `<span class="ac-pill danger">受阻</span>`
                        : `<span class="ac-pill">待办</span>`;
                return `
                  <div class="ac-todo-item is-${esc(td.status)}">
                    <button
                      type="button"
                      class="ac-todo-check is-${esc(td.status)} is-clickable"
                      data-toggle-todo="${esc(td.id)}"
                      data-next-status="${isDone ? 'todo' : 'done'}"
                      title="${isDone ? '标为待办' : '标为已完成'}"
                      aria-label="${isDone ? '标为待办' : '标为已完成'}"
                    >${icon}</button>
                    <div class="ac-todo-main">
                      <div class="ac-todo-title">${esc(td.title)}</div>
                      <div class="ac-todo-meta">
                        ${
                          td.assignee
                            ? `<span class="ac-todo-assignee">${td.roleObj ? renderRoleAvatar(td.roleObj, 'xs') : ''}<span>${esc(td.assignee)}</span></span>`
                            : ''
                        }
                        ${stPill}
                        ${
                          td.msgId
                            ? `<button type="button" class="ac-todo-jump" data-jump-msg="${esc(td.msgId)}">定位 ↗</button>`
                            : ''
                        }
                      </div>
                    </div>
                    <button
                      type="button"
                      class="ac-todo-del-btn"
                      data-del-todo="${esc(td.id)}"
                      title="删除任务"
                      aria-label="删除任务"
                    >✕</button>
                  </div>
                `;
              })
              .join('')}
          </div>
        `
        : `
          ${todoQuickAddHtml}
          <div class="ac-inspector-empty ac-todo-empty">
            <div>暂无任务</div>
          </div>
        `;

      rightHtml = todoListBodyHtml;
    } else if (rightTab === 'artifacts') {
      const mergedRoomArts = currentRoomArtifacts;

      const artSectionHtml = `
        <div class="ac-inspector-sec-head">
          <span class="ac-title-with-ico">${AC_ICONS.package}<span>本频道产物 (${mergedRoomArts.length})</span></span>
          <button type="button" class="ac-btn subtle sm" id="acBtnOpenArtifactsHub">${AC_ICONS.package}<span>统一产物管理 ↗</span></button>
        </div>
        ${
          mergedRoomArts.length
            ? mergedRoomArts
                .map((a) => {
                  const isImg = a.category === 'image' || String(a.mimeType || '').startsWith('image/');
                  const isHtml = a.category === 'html' || String(a.mimeType || '').includes('text/html');
                  const ic = isHtml ? AC_ICONS.globe : isImg ? AC_ICONS.image : a.category === 'code' ? AC_ICONS.code : a.category === 'report' ? AC_ICONS.fileText : a.category === 'config' ? AC_ICONS.settings : AC_ICONS.paperclip;
                  const proto = a.protocol || 'local';
                  const url = a.previewUrl || `/api/agent-chat/artifacts/${encodeURIComponent(a.id)}/content`;
                  const dlUrl = `${url}${url.includes('?') ? '&' : '?'}download=1`;
                  const title = String(a.title || a.filename || a.id).replace(/^(?:🖼️|📄|📎)\s*/, '');
                  const sz = fmtBytesMini(a.sizeBytes);
                  const artRoleName =
                    String(a.roleName || '').trim() ||
                    (a.roleId ? rMap.get(a.roleId)?.name || a.roleId : '') ||
                    (a.source === 'upload' ? '用户上传' : '');
                  return `
              <div class="ac-card ac-room-art-card">
                <div style="display:flex;align-items:center;gap:6px;min-width:0;">
                  <span style="display:inline-flex;flex-shrink:0;">${ic}</span>
                  <span class="mono" style="font-size:12px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;" title="${esc(title)}">${esc(title)}</span>
                  ${artRoleName ? `<span class="ac-pill indigo" title="产出角色：${esc(artRoleName)}">${esc(artRoleName)}</span>` : ''}
                  <span class="ac-pill teal">${esc(proto)}</span>
                </div>
                ${
                  a.storagePath
                    ? `<div class="ac-room-art-path mono" title="${esc(a.storagePath)}">${esc(a.storagePath)}</div>`
                    : a.content
                      ? `<pre class="ac-code" style="max-height:76px;">${esc(a.content)}</pre>`
                      : ''
                }
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                  <span class="mono" style="font-size:10.5px;color:var(--text-muted);">${esc(sz ? `${sz} · ` : '')}${esc(fmtClock(a.createdAt))}</span>
                  <div style="display:flex;gap:5px;flex-wrap:wrap;">
                    ${
                      a.messageId
                        ? `<button type="button" class="ac-btn subtle sm" data-jump-art-msg="${esc(a.messageId)}" title="滚动并高亮对应对话消息">定位消息</button>`
                        : ''
                    }
                    ${
                      isImg
                        ? `<button type="button" class="ac-btn subtle sm" data-chat-lightbox-url="${esc(url)}" data-chat-lightbox-title="${esc(title)}">预览</button><button type="button" class="ac-btn subtle sm" data-open-art-hub-item="${esc(a.id)}">详情</button>`
                        : `<button type="button" class="ac-btn subtle sm" data-open-art-hub-item="${esc(a.id)}">预览</button>`
                    }
                    <button
                      type="button"
                      class="ac-btn subtle sm"
                      data-cite-artifact-id="${esc(a.id)}"
                      data-cite-artifact-label="${esc(title)}"
                      data-cite-artifact-category="${esc(a.category || (isImg ? 'image' : 'file'))}"
                    >引用</button>
                    <a class="ac-btn subtle sm" href="${esc(dlUrl)}" download style="text-decoration:none;">下载</a>
                  </div>
                </div>
              </div>
            `;
                })
                .join('')
            : `<div class="ac-inspector-empty compact">暂无产物</div>`
        }
      `;

      const resultsSectionHtml = `
        <div class="ac-inspector-sec-head" style="margin-top:4px;">
          <span>📋 阶段结果汇报</span>
          <span class="ac-pill mono">${esc(String(completedResults.length))}</span>
        </div>
        ${
          completedResults.length
            ? completedResults
                .map((m) => {
                  const roleObj = rMap.get(m.roleId) || { id: m.roleId || 'chief', name: m.roleName || m.senderName || 'Agent' };
                  const isChiefInAssistant = inAssistant && (!m.roleId || m.roleId === 'chief');
                  const roleDisplay = isChiefInAssistant ? '小黑' : m.roleName || m.senderName || roleObj.name || 'Agent';
                  const egm = m.egmReview || m.reviewCard;
                  const egmVerdict = String(egm?.status || egm?.verdict || '').toLowerCase();
                  const egmPassed = ['completed', 'passed', 'approved', 'ok'].includes(egmVerdict);
                  const panelTags = Array.isArray(m.panelCards)
                    ? m.panelCards.slice(0, 2).map((pc) => {
                        const firstKpi = Array.isArray(pc?.kpis) && pc.kpis[0] ? `${pc.kpis[0].label} ${pc.kpis[0].value}` : pc?.badge || '';
                        return `<span class="ac-pill teal">📊 ${esc(pc?.title || '面板')}${firstKpi ? ` · ${esc(firstKpi)}` : ''}</span>`;
                      }).join('')
                    : '';
                  const summaryTxt = stripMdExcerpt(m.content || '', 130);
                  return `
                    <div class="ac-card ac-result-card">
                      <div class="ac-result-head">
                        ${renderRoleAvatar(roleObj, 'xs')}
                        <strong style="font-size:12px;">${esc(roleDisplay)}</strong>
                        ${egmPassed ? '<span class="ac-pill ok">✓ EGM 通过</span>' : ''}
                        <span class="mono" style="margin-left:auto;font-size:10px;color:var(--text-muted);">${esc(fmtClock(m.updatedAt || m.createdAt))}</span>
                      </div>
                      ${panelTags ? `<div class="ac-tags">${panelTags}</div>` : ''}
                      ${summaryTxt ? `<div class="ac-result-excerpt">${esc(summaryTxt)}</div>` : ''}
                      <div class="ac-task-foot">
                        <button type="button" class="ac-btn subtle sm" data-ac-copy="${esc(m.content || summaryTxt)}">复制结论</button>
                        <button type="button" class="ac-btn subtle sm" data-jump-msg="${esc(m.id)}">定位消息 ↗</button>
                      </div>
                    </div>
                  `;
                })
                .join('')
            : `<div class="ac-inspector-empty compact">角色完成任务后，核心结论与面板摘要将自动汇总在此</div>`
        }
      `;

      rightHtml = `${artSectionHtml}${resultsSectionHtml}`;
    } else if (rightTab === 'members') {
      const inspectedRole = inspectRoleId
        ? roomMembers.find((r) => r.id === inspectRoleId) || roles.find((r) => r.id === inspectRoleId) || null
        : null;

      if (inspectedRole) {
        const r = inspectedRole;
        const roleTasks = inspectorTasks.filter((t) => (t.msg?.roleId || t.role?.id) === r.id);
        const rRunning = roleTasks.filter((t) => t.isRun).length;
        const rDone = roleTasks.filter((t) => t.isDone).length;
        const rModelRaw = r.model || r.defaultModel || 'dsh-auto';
        const rModelDisp =
          (r.id === 'chief' || r.isSteward) && (!r.model && !r.defaultModel || rModelRaw === 'dsh-auto')
            ? 'gemini-4-neon · high'
            : shortModelName(rModelRaw);
        const rKeywords = Array.isArray(r.keywords) ? r.keywords.filter(Boolean) : [];
        const rDesc = String(r.roleDesc || r.desc || '').trim();
        const rDef = String(r.definition || r.systemPrompt || '').trim();

        rightHtml = `
          <div class="ac-right-role-detail" id="acRightRoleDetail">
            <div class="ac-rrd-topbar">
              <button type="button" class="ac-btn subtle sm" id="acBtnRightRoleBack">← 返回角色列表</button>
              <span class="ac-rrd-topbar-name">${esc(r.name)}</span>
            </div>

            <div class="ac-rrd-card">
              <div class="ac-rrd-hero">
                ${renderRoleAvatar(r, 'xl')}
                <div class="ac-rrd-hero-main">
                  <div class="ac-rrd-name-row">
                    <strong>${esc(r.name)}</strong>
                    <span class="mono ac-rrd-handle">@${esc(r.id)}</span>
                  </div>
                  <div class="ac-tags">
                    ${r.isSteward ? '<span class="ac-pill indigo">群管家</span>' : ''}
                    ${r.isReviewer ? '<span class="ac-pill ok">自动审核</span>' : ''}
                    ${r.builtin ? '<span class="ac-pill">内置</span>' : '<span class="ac-pill teal">自建</span>'}
                    ${renderRoleModelPillHtml(r, { compact: true })}
                  </div>
                </div>
              </div>

              <div class="ac-rrd-stats">
                <div class="ac-rrd-stat">
                  <span class="ac-rrd-stat-val mono ${rRunning > 0 ? 'tone-blue' : ''}">${esc(String(rRunning))}</span>
                  <span class="ac-rrd-stat-lbl">本频道进行中</span>
                </div>
                <div class="ac-rrd-stat">
                  <span class="ac-rrd-stat-val mono tone-ok">${esc(String(rDone))}</span>
                  <span class="ac-rrd-stat-lbl">本频道已完成</span>
                </div>
                <div class="ac-rrd-stat">
                  <span class="ac-rrd-stat-val mono">${esc(String(roleTasks.length))}</span>
                  <span class="ac-rrd-stat-lbl">累计参与</span>
                </div>
              </div>

              <div class="ac-rrd-sec">
                <div class="ac-rrd-sec-lbl">职责定位</div>
                <div class="ac-rrd-sec-text">${esc(rDesc || '暂未填写职责定位')}</div>
              </div>

              ${
                rDef && rDef !== rDesc
                  ? `
                <div class="ac-rrd-sec">
                  <div class="ac-rrd-sec-lbl">系统指令与能力说明</div>
                  <div class="ac-rrd-sec-text is-def">${esc(rDef)}</div>
                </div>
              `
                  : ''
              }

              <div class="ac-rrd-sec">
                <div class="ac-rrd-sec-lbl ac-title-with-ico">${AC_ICONS.zap}<span>已装配技能 (${getRoleBoundSkills(r.id).length})</span></div>
                ${
                  getRoleBoundSkills(r.id).length
                    ? `<div class="ac-tags">${getRoleBoundSkills(r.id)
                        .map(
                          (sk) =>
                            `<span class="ac-pill teal ac-title-with-ico" title="${esc(sk.description || sk.instruction || sk.name)}">${AC_ICONS.zap}<span>${esc(sk.name)}${sk.command ? ` (${esc(sk.command)})` : ''}</span></span>`
                        )
                        .join('')}</div>`
                    : `<div class="ac-rrd-sec-muted">暂未装配专属 Skill</div>`
                }
              </div>

              <div class="ac-rrd-sec">
                <div class="ac-rrd-sec-lbl">路由触发关键词 (${rKeywords.length})</div>
                ${
                  rKeywords.length
                    ? `<div class="ac-tags">${rKeywords.map((k) => renderHashLabel(k, { tone: 'indigo' })).join('')}</div>`
                    : `<div class="ac-rrd-sec-muted">未设置关键词</div>`
                }
              </div>

              <div class="ac-rrd-foot">
                <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                  ${!inDm && !inAssistant ? `<button type="button" class="ac-btn primary sm" data-insert-at="@${esc(r.name)}">@ 点名发言</button>` : ''}
                </div>
                <button type="button" class="ac-btn subtle sm" data-goto-role-settings="${esc(r.id)}">去角色管理编辑 ↗</button>
              </div>
            </div>
          </div>
        `;
      } else {
        const isChannelRoom = Boolean(room) && !inAssistant && !inDm;
        const memberIdSet = new Set(roomMembers.map((m) => m.id));
        const availableToAddRoles = isChannelRoom
          ? roles.filter((r) => r.enabled !== false && !memberIdSet.has(r.id))
          : [];

        const memberCardsHtml = roomMembers
          .map((r) => {
            const runningCnt = activeSubagents.filter((s) => s.roleId === r.id).length;
            const canRemove = isChannelRoom && r.id !== 'chief' && !r.isSteward;
            return `
              <div
                class="ac-card ac-member-card is-clickable"
                data-open-role-detail="${esc(r.id)}"
                role="button"
                tabindex="0"
                title="点击在侧边栏查看「${esc(r.name)}」详细介绍"
              >
                <div style="display:flex;align-items:center;gap:9px;">
                  ${renderRoleAvatar(r, 'lg')}
                  <div style="flex:1;min-width:0;">
                    <div style="font-size:13px;font-weight:700;display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                      <span>${esc(r.name)}</span>
                      ${r.isSteward ? '<span class="ac-pill indigo">群管家</span>' : ''}
                      ${r.isReviewer ? '<span class="ac-pill ok">自动审核</span>' : ''}
                      ${runningCnt > 0 ? `<span class="ac-pill blue">${runningCnt} 并发中</span>` : ''}
                    </div>
                    <div style="font-size:11px;color:var(--text-secondary);">${esc(r.roleDesc || r.desc || '')}</div>
                  </div>
                  ${
                    canRemove
                      ? `<button type="button" class="ac-member-remove-btn" data-remove-room-role="${esc(r.id)}" title="将「${esc(r.name)}」移出本频道">移出</button>`
                      : ''
                  }
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;">
                  <div style="min-width:0;flex:1;overflow:hidden;">${renderRoleModelPillHtml(r, { compact: true })}</div>
                  <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                    ${!inDm && !inAssistant ? `<button type="button" class="ac-btn subtle sm" data-insert-at="@${esc(r.name)}">@ 点名</button>` : ''}
                    <span class="ac-member-detail-cue">详情 ›</span>
                  </div>
                </div>
              </div>
            `;
          })
          .join('');

        const addRolesSectionHtml = availableToAddRoles.length
          ? `
            <div class="ac-room-add-roles-box">
              <div class="ac-room-add-roles-head">
                <span class="ac-room-add-roles-title">+ 拉入角色</span>
                <span class="mono" style="font-size:10px;color:var(--text-muted);">点击即加入</span>
              </div>
              <div class="ac-room-add-roles-chips">
                ${availableToAddRoles
                  .map(
                    (r) => `
                  <button
                    type="button"
                    class="ac-room-add-role-chip"
                    data-add-room-role="${esc(r.id)}"
                    title="拉入「${esc(r.name)}」加入当前频道"
                  >
                    <span class="ac-room-add-role-av">${renderRoleAvatar(r, 'xs')}</span>
                    <span>${esc(r.name)}</span>
                    <span class="ac-room-add-plus">+</span>
                  </button>
                `
                  )
                  .join('')}
              </div>
            </div>
          `
          : '';

        rightHtml = `${memberCardsHtml}${addRolesSectionHtml}`;
      }
    }

    const roleCtxItems = (() => {
      const serverRoleCtxs = Array.isArray(contextStats?.roleContexts) ? contextStats.roleContexts : null;
      if (serverRoleCtxs && serverRoleCtxs.length > 0) {
        return serverRoleCtxs
          .map((rc) => {
            const rObj = rMap.get(rc.roleId) || { id: rc.roleId, name: rc.roleName || rc.roleId || 'Agent' };
            const used = Number(rc.usedTokens || 0);
            const bgt = resolveRoleContextWindow(rObj, rc.maxInputTokens || rc.contextWindow || rc.budgetTokens || budgetTok);
            const sysT = Number(rc.systemTokens || 0);
            const sumT = Number(rc.summaryTokens || 0);
            const toolT = Number(rc.toolTokens || 0);
            const dlgT =
              rc.dialogueTokens !== undefined && rc.dialogueTokens !== null
                ? Number(rc.dialogueTokens || 0)
                : Math.max(0, used - sysT - sumT - toolT);
            const pctVal = bgt > 0 ? Math.min(100, Math.round((used / bgt) * 100)) : 0;
            const rawCache = rc.cacheHitRate !== undefined && rc.cacheHitRate !== null ? hitRatePct(rc.cacheHitRate) : null;
            return {
              roleId: rc.roleId || rObj.id,
              role: rObj,
              roleName: rc.roleName || rObj.name || rc.roleId,
              usedTokens: used,
              budgetTokens: bgt,
              pct: pctVal,
              systemTokens: sysT,
              summaryTokens: sumT,
              dialogueTokens: dlgT,
              toolTokens: toolT,
              activeMessageCount: Number(rc.activeMessageCount ?? rc.messageCount ?? 0),
              cacheHitRate: rawCache !== null ? Math.round(rawCache) : null,
              compactCount: Number(rc.compactCount || 0),
              savedTokensTotal: Number(rc.savedTokensTotal || 0),
              canCompact: rc.canCompact !== undefined ? Boolean(rc.canCompact) : used > 600 && Number(rc.activeMessageCount ?? 0) > 1,
              summaryExcerpt: String(rc.summaryExcerpt || '').trim(),
            };
          })
          .sort((a, b) => b.usedTokens - a.usedTokens);
      }
      // Client-side fallback estimation from channel messages, sorted descending
      const estMap = new Map();
      const candidateRoles = inSubagent && subRole
        ? [subRole]
        : inAssistant
          ? [rMap.get('chief') || { id: 'chief', name: '小黑', avatar: 'chief' }]
          : inDm && dmRole
            ? [dmRole]
            : roomMembers.length
              ? roomMembers
              : roles;
      for (const r of candidateRoles) {
        if (!r?.id) continue;
        estMap.set(r.id, {
          roleId: r.id,
          role: r,
          roleName: r.name || r.id,
          systemTokens: 160,
          summaryTokens: 0,
          dialogueTokens: 0,
          toolTokens: 0,
          budgetTokens: resolveRoleContextWindow(r, budgetTok),
          activeMessageCount: 0,
          cachedTokens: 0,
          inputTokens: 0,
          compactCount: 0,
          savedTokensTotal: 0,
          summaryExcerpt: '',
        });
      }
      for (const m of messages) {
        if (!m || m.senderType !== 'agent') continue;
        const rid = m.roleId || 'chief';
        if (!estMap.has(rid)) {
          const rObj = rMap.get(rid) || { id: rid, name: m.roleName || m.senderName || rid };
          estMap.set(rid, {
            roleId: rid,
            role: rObj,
            roleName: rObj.name,
            systemTokens: 160,
            summaryTokens: 0,
            dialogueTokens: 0,
            toolTokens: 0,
            budgetTokens: resolveRoleContextWindow(rObj, budgetTok),
            activeMessageCount: 0,
            cachedTokens: 0,
            inputTokens: 0,
            compactCount: 0,
            savedTokensTotal: 0,
            summaryExcerpt: '',
          });
        }
        const rec = estMap.get(rid);
        rec.activeMessageCount += 1;
        const tok = Number(m.tokenEst || Math.ceil(String(m.content || '').length / 2.2));
        rec.dialogueTokens += tok;
        if (Array.isArray(m.traces) && m.traces.length) {
          const tChars = m.traces.reduce((acc, tr) => acc + String(tr.output || '').length + String(tr.args || '').length, 0);
          rec.toolTokens += Math.ceil(tChars / 3);
        }
        const u = m.usage || m.meta?.usage || null;
        const cTok = Number(u?.cachedTokens ?? u?.cacheReadTokens ?? 0);
        const iTok = Number(u?.inputTokens ?? u?.promptTokens ?? 0);
        if (cTok > 0) rec.cachedTokens += cTok;
        if (iTok > 0) rec.inputTokens += iTok;
      }
      return Array.from(estMap.values())
        .map((rec) => {
          const sysT = rec.activeMessageCount > 0 ? rec.systemTokens : 0;
          const totalUsed = Math.min(rec.budgetTokens, sysT + rec.summaryTokens + rec.dialogueTokens + rec.toolTokens);
          const pctVal = rec.budgetTokens > 0 ? Math.min(100, Math.round((totalUsed / rec.budgetTokens) * 100)) : 0;
          const cRate =
            rec.inputTokens > 0 && rec.cachedTokens > 0
              ? Math.round((rec.cachedTokens / Math.max(rec.inputTokens, rec.cachedTokens)) * 100)
              : null;
          return {
            ...rec,
            systemTokens: sysT,
            usedTokens: totalUsed,
            pct: pctVal,
            cacheHitRate: cRate,
            canCompact: rec.activeMessageCount >= 2 || totalUsed >= 800,
          };
        })
        .sort((a, b) => b.usedTokens - a.usedTokens);
    })();

    const renderStageCtxStripHtml = () => {
      if (inAssistant || inDm || inSubagent) {
        const targetId = inSubagent ? subRole?.id || '' : inAssistant ? 'chief' : dmRole?.id || '';
        const rc = roleCtxItems.find((x) => x.roleId === targetId) || roleCtxItems[0];
        if (!rc) return '';
        const toneCls = rc.pct >= 90 ? 'is-danger' : rc.pct >= 75 ? 'is-warn' : '';
        const isSelected = rightTab === 'context' && highlightedCtxRoleId === rc.roleId;
        const barW = rc.usedTokens > 0 ? Math.max(3, rc.pct) : 0;
        const usedDisp = fmtContextTokens(rc.usedTokens);
        const maxDisp = fmtContextTokens(rc.budgetTokens);
        const tip = `${rc.roleName} · 上下文 ${usedDisp} / ${maxDisp} (${rc.pct}%) — 点击查看 4 层明细`;
        return `
          <div class="ac-stage-ctx-strip" aria-label="上下文占用">
            <button
              type="button"
              class="ac-ctx-bar-pill ${toneCls} ${isSelected ? 'is-active' : ''}"
              data-inspect-role-ctx="${esc(rc.roleId)}"
              title="${esc(tip)}"
            >
              <span class="ac-ctx-bar-lbl">上下文</span>
              <span class="ac-ctx-bar-track">
                <span class="ac-ctx-bar-fill ${toneCls}" style="width:${barW}%;"></span>
              </span>
              <span class="ac-ctx-bar-val mono">${esc(usedDisp)} / ${esc(maxDisp)}</span>
            </button>
          </div>
        `;
      }

      // Multi-role channel: sleek compact role avatar + micro context bar chips (up to 3 + overflow)
      const effectiveItems = roleCtxItems.slice(0, 3);
      if (!effectiveItems.length) return '';
      const overflowCount = Math.max(0, roleCtxItems.length - effectiveItems.length);
      return `
        <div class="ac-stage-ctx-strip" aria-label="各角色上下文占用">
          ${effectiveItems
            .map((rc) => {
              const toneCls = rc.pct >= 90 ? 'is-danger' : rc.pct >= 75 ? 'is-warn' : '';
              const isSelected = rightTab === 'context' && highlightedCtxRoleId === rc.roleId;
              const barW = rc.usedTokens > 0 ? Math.max(4, rc.pct) : 0;
              const usedDisp = fmtContextTokens(rc.usedTokens);
              const maxDisp = fmtContextTokens(rc.budgetTokens);
              const tip = `${rc.roleName} · 上下文 ${usedDisp} / ${maxDisp} (${rc.pct}%) — 点击查看 4 层明细`;
              return `
                <button
                  type="button"
                  class="ac-ctx-bar-pill is-channel-chip ${toneCls} ${isSelected ? 'is-active' : ''}"
                  data-inspect-role-ctx="${esc(rc.roleId)}"
                  title="${esc(tip)}"
                >
                  <span class="ac-stage-ctx-av">${renderRoleAvatar(rc.role, 'xs')}</span>
                  <span class="ac-ctx-bar-track is-mini">
                    <span class="ac-ctx-bar-fill ${toneCls}" style="width:${barW}%;"></span>
                  </span>
                  <span class="ac-ctx-bar-val mono">${esc(usedDisp)}/${esc(maxDisp)}</span>
                </button>
              `;
            })
            .join('')}
          ${
            overflowCount > 0
              ? `<button type="button" class="ac-stage-ctx-more mono" data-inspect-role-ctx="" title="查看全部 ${roleCtxItems.length} 位角色的上下文详情">+${overflowCount}</button>`
              : ''
          }
        </div>
      `;
    };

    if (rightTab === 'brain' && inAssistant) {
      rightHtml = `<div class="ac-brain-pane-host" id="acBrainPaneHost"></div>`;
    } else if (rightTab === 'context') {
      const anyCompactable = roleCtxItems.some((x) => x.canCompact) || usedTok > 600;
      const isCompactingAll = compactingKey === 'all';

      rightHtml = `
        <div class="ac-ctx-mgr-head">
          <div class="ac-ctx-mgr-top">
            <div style="min-width:0;">
              <div class="ac-ctx-mgr-title">各角色独立上下文</div>
              <div class="ac-ctx-mgr-sub-note mono">${roleCtxItems.length} 位角色 · 独立窗口</div>
            </div>
            <button
              type="button"
              class="ac-btn primary sm"
              id="acBtnCompactAllCtx"
              ${isCompactingAll || Boolean(compactingKey) || !anyCompactable ? 'disabled' : ''}
              title="一键压缩当前频道所有可压缩角色的独立上下文历史"
            >${isCompactingAll ? '压缩中…' : `${AC_ICONS.minimize}<span>一键压缩全部</span>`}</button>
          </div>
        </div>

        <div class="ac-role-ctx-list">
          ${
            roleCtxItems.length
              ? roleCtxItems
                  .map((rc) => {
                    const isBusy = compactingKey === rc.roleId || isCompactingAll;
                    const disabled = isBusy || !rc.canCompact;
                    const isHighlighted = highlightedCtxRoleId === rc.roleId;
                    const usedDisp = fmtContextTokens(rc.usedTokens);
                    const maxDisp = fmtContextTokens(rc.budgetTokens);
                    const denom = Math.max(
                      1,
                      rc.budgetTokens,
                      rc.systemTokens + rc.summaryTokens + rc.dialogueTokens + rc.toolTokens
                    );
                    let sysW = rc.systemTokens > 0 ? Math.max(1.2, (rc.systemTokens / denom) * 100) : 0;
                    let sumW = rc.summaryTokens > 0 ? Math.max(1.2, (rc.summaryTokens / denom) * 100) : 0;
                    let dlgW = rc.dialogueTokens > 0 ? Math.max(1.2, (rc.dialogueTokens / denom) * 100) : 0;
                    let toolW = rc.toolTokens > 0 ? Math.max(1.2, (rc.toolTokens / denom) * 100) : 0;
                    const sumWAll = sysW + sumW + dlgW + toolW;
                    if (sumWAll > 100) {
                      const scale = 100 / sumWAll;
                      sysW *= scale;
                      sumW *= scale;
                      dlgW *= scale;
                      toolW *= scale;
                    }
                    const cacheBadgeHtml =
                      rc.cacheHitRate !== null
                        ? `<span class="ac-role-cache-pill is-live">缓存命中 ${rc.cacheHitRate}%</span>`
                        : `<span class="ac-role-cache-pill">缓存命中 —</span>`;
                    const compactStatHtml =
                      rc.compactCount > 0
                        ? `<span class="ac-role-compact-stat mono">已压缩 ${rc.compactCount} 次${rc.savedTokensTotal > 0 ? ` · 省 ${esc(fmtContextTokens(rc.savedTokensTotal))}` : ''}</span>`
                        : `<span class="ac-role-compact-stat mono">尚未压缩</span>`;
                    return `
                      <div class="ac-role-ctx-card ${isHighlighted ? 'is-highlighted' : ''}" data-role-ctx-card="${esc(rc.roleId)}">
                        <div class="ac-role-ctx-top">
                          ${renderRoleAvatar(rc.role, 'sm')}
                          <div class="ac-role-ctx-id">
                            <div class="ac-role-ctx-name">${esc(rc.roleName)}</div>
                          </div>
                          <button
                            type="button"
                            class="ac-btn subtle sm ac-role-ctx-btn"
                            data-compact-role-ctx="${esc(rc.roleId)}"
                            ${disabled ? 'disabled' : ''}
                            title="${rc.canCompact ? `单独压缩「${rc.roleName}」的独立上下文` : '该角色上下文已精简'}"
                          >${isBusy ? '压缩中…' : rc.canCompact ? '压缩' : '已精简'}</button>
                        </div>
                        <div class="ac-role-ctx-meter-row" title="人设与技能 ${esc(fmtContextTokens(rc.systemTokens))} · 冻结摘要 ${esc(fmtContextTokens(rc.summaryTokens))} · 近期对话 ${esc(fmtContextTokens(rc.dialogueTokens))} · 工具输出 ${esc(fmtContextTokens(rc.toolTokens))}">
                          <span class="ac-ctx-bar-lbl">上下文</span>
                          <div class="ac-role-ctx-stack is-inline">
                            ${sysW > 0 ? `<span class="ac-ctx-seg-bar is-sys" style="width:${sysW.toFixed(2)}%;"></span>` : ''}
                            ${sumW > 0 ? `<span class="ac-ctx-seg-bar is-sum" style="width:${sumW.toFixed(2)}%;"></span>` : ''}
                            ${dlgW > 0 ? `<span class="ac-ctx-seg-bar is-dlg" style="width:${dlgW.toFixed(2)}%;"></span>` : ''}
                            ${toolW > 0 ? `<span class="ac-ctx-seg-bar is-tool" style="width:${toolW.toFixed(2)}%;"></span>` : ''}
                          </div>
                          <span class="ac-ctx-bar-val mono">${esc(usedDisp)} / ${esc(maxDisp)}</span>
                        </div>
                        <div class="ac-role-ctx-grid">
                          <div class="ac-role-ctx-cell">
                            <span class="ac-ctx-cell-lbl"><i class="ac-ctx-dot is-sys"></i>人设与技能</span>
                            <strong class="ac-ctx-cell-val mono">${esc(fmtContextTokens(rc.systemTokens))}</strong>
                          </div>
                          <div class="ac-role-ctx-cell">
                            <span class="ac-ctx-cell-lbl"><i class="ac-ctx-dot is-sum"></i>冻结摘要</span>
                            <strong class="ac-ctx-cell-val mono">${esc(fmtContextTokens(rc.summaryTokens))}</strong>
                          </div>
                          <div class="ac-role-ctx-cell">
                            <span class="ac-ctx-cell-lbl"><i class="ac-ctx-dot is-dlg"></i>近期对话(${rc.activeMessageCount}条)</span>
                            <strong class="ac-ctx-cell-val mono">${esc(fmtContextTokens(rc.dialogueTokens))}</strong>
                          </div>
                          <div class="ac-role-ctx-cell">
                            <span class="ac-ctx-cell-lbl"><i class="ac-ctx-dot is-tool"></i>工具输出</span>
                            <strong class="ac-ctx-cell-val mono">${esc(fmtContextTokens(rc.toolTokens))}</strong>
                          </div>
                        </div>
                        <div class="ac-role-ctx-foot">
                          ${cacheBadgeHtml}
                          ${compactStatHtml}
                        </div>
                        ${
                          rc.summaryExcerpt
                            ? `<div class="ac-role-ctx-summary" title="${esc(rc.summaryExcerpt)}">${esc(rc.summaryExcerpt)}</div>`
                            : ''
                        }
                      </div>
                    `;
                  })
                  .join('')
              : `<div class="ac-inspector-empty compact">暂无角色上下文占用记录</div>`
          }
        </div>
      `;
    }

    const stageCtxStripHtml = renderStageCtxStripHtml();

    if (rightOnly) {
      return {
        rightHtml,
        todoSummary,
        deliverableTotal,
        roomMembersCount: roomMembers.length,
      };
    }

    const renderMsgListWithGaps = (list) =>
      list
        .map((m, idx) => {
          let gapHtml = '';
          const curTs = Date.parse(m.createdAt || '');
          const prevTs = idx > 0 ? Date.parse(list[idx - 1]?.createdAt || '') : 0;
          if (idx > 0 && Number.isFinite(curTs) && Number.isFinite(prevTs) && curTs - prevTs >= 3600000) {
            gapHtml = `<div class="ac-time-gap">${esc(fmtClock(curTs))}</div>`;
          }
          return gapHtml + renderMessageItem(m, rMap);
        })
        .join('');

    const streamInnerHtml = messages.length
      ? (() => {
          // Split messages into archived context segments separated by divider messages, plus active live tail
          const segments = [];
          let curBucket = [];
          for (const m of messages) {
            if (m && m.senderType === 'divider') {
              segments.push({ divider: m, msgs: curBucket });
              curBucket = [];
            } else if (m) {
              curBucket.push(m);
            }
          }
          const liveMsgs = curBucket;

          // Only show the most recent collapsed divider by default; reveal older ones progressively when scrolling to top
          const visSegCount = Math.min(segments.length, getRoomVisibleSegmentCount(activeRoomId));
          const hiddenOlderSegCount = Math.max(0, segments.length - visSegCount);
          const visibleSegments = hiddenOlderSegCount > 0 ? segments.slice(hiddenOlderSegCount) : segments;
          const olderSegHintHtml =
            hiddenOlderSegCount > 0
              ? `
                <div class="ac-older-seg-bar">
                  <button type="button" class="ac-older-seg-btn" data-reveal-older-seg="1" title="上滑到顶部或点击查看上一次折叠历史">
                    <span>↑ 上滑或点击查看更早的折叠记录（还有 ${hiddenOlderSegCount} 次）</span>
                  </button>
                </div>
              `
              : '';

          const segmentsHtml = olderSegHintHtml + visibleSegments
            .map(({ divider: div, msgs: segMsgs }) => {
              const firstUser = segMsgs.find((x) => x.senderType === 'user' && String(x.content || '').trim());
              const rawFirstUser = firstUser ? String(firstUser.content || '').replace(/\s+/g, ' ').trim() : '';
              const fallbackTitle = rawFirstUser
                ? rawFirstUser.length > 28
                  ? `${rawFirstUser.slice(0, 28)}…`
                  : rawFirstUser
                : '历史对话段';
              const segTitle = String(div.meta?.segmentTitle || '').trim() || fallbackTitle;
              const ageFold = getAgeFoldDividerInfo(div, segMsgs);
              const segCount = ageFold.segCount;
              const isExpanded = expandedSegmentIds.has(div.id);
              const capLabel = ageFold.isAgeFold
                ? `📅 ${esc(ageFold.dateLabel)} 自动归档 · ${segCount} 条消息${ageFold.memoryExtractedCount > 0 ? ` · 已沉淀 ${ageFold.memoryExtractedCount} 条记忆` : ''}`
                : `📦 历史对话段 · 「${esc(segTitle)}」 · ${segCount} 条`;
              const bodyHtml =
                isExpanded && segMsgs.length > 0
                  ? `
                    <div class="ac-archived-segment-body">
                      <div class="ac-archived-segment-cap">
                        <span class="ac-archived-segment-cap-lbl">${capLabel}</span>
                        <button type="button" class="ac-seg-collapse-btn" data-toggle-segment="${esc(div.id)}">收起历史段 ▴</button>
                      </div>
                      <div class="ac-archived-segment-msgs">
                        ${renderMsgListWithGaps(segMsgs)}
                      </div>
                      <div class="ac-archived-segment-foot">
                        <button type="button" class="ac-seg-collapse-btn" data-toggle-segment="${esc(div.id)}">收起历史段 ▴</button>
                      </div>
                    </div>
                  `
                  : '';
              const barLabel =
                segCount > 0
                  ? `📦 已清空上下文 · 「${esc(segTitle)}」 · ${segCount} 条消息`
                  : `✨ ${esc(div.content || '上下文已清空 · 以下开启新对话')}`;
              const pillContentHtml = ageFold.isAgeFold
                ? `
                    <span class="ac-age-fold-label">📅 ${esc(ageFold.dateLabel)} 自动归档</span>
                    <span class="ac-age-fold-meta mono">${segCount} 条消息</span>
                    ${
                      ageFold.memoryExtractedCount > 0
                        ? `<span class="ac-age-fold-mem-badge" title="折叠前已自动提炼并保存至长期记忆">已沉淀 ${ageFold.memoryExtractedCount} 条记忆</span>`
                        : ''
                    }
                    ${
                      ageFold.summarySnippet
                        ? `<span class="ac-age-fold-snippet" title="${esc(ageFold.rawSnippet)}">${esc(ageFold.summarySnippet)}</span>`
                        : ''
                    }
                  `
                : `<span class="ac-clear-divider-text">${barLabel}</span>`;
              return `
                <div class="ac-archived-segment ${isExpanded ? 'is-expanded' : ''} ${ageFold.isAgeFold ? 'is-age-fold' : ''}" data-segment-divider="${esc(div.id)}">
                  ${bodyHtml}
                  <div class="ac-clear-divider-bar ${isExpanded ? 'is-expanded' : ''} ${ageFold.isAgeFold ? 'is-age-fold' : ''}" data-msg-id="${esc(div.id)}">
                    <span class="ac-clear-divider-line" aria-hidden="true"></span>
                    <span class="ac-clear-divider-pill ${ageFold.isAgeFold ? 'is-age-fold' : ''}">
                      ${pillContentHtml}
                      ${
                        segMsgs.length > 0
                          ? `<button type="button" class="ac-divider-toggle" data-toggle-segment="${esc(div.id)}" aria-expanded="${String(isExpanded)}">${isExpanded ? '收起历史 ▴' : '展开历史 ▾'}</button>`
                          : ''
                      }
                      <button type="button" class="ac-divider-undo" data-undo-divider="${esc(div.id)}">撤销分割</button>
                    </span>
                    <span class="ac-clear-divider-line" aria-hidden="true"></span>
                  </div>
                </div>
              `;
            })
            .join('');

          const visLim = getRoomVisibleHistoryLimit(activeRoomId);
          const hiddenCount = liveMsgs.length > visLim ? liveMsgs.length - visLim : 0;
          const visibleLiveMsgs = hiddenCount > 0 ? liveMsgs.slice(hiddenCount) : liveMsgs;
          const foldBannerHtml =
            hiddenCount > 0
              ? `
                <div class="ac-history-fold-bar" id="acHistoryFoldBar">
                  <div class="ac-history-fold-pill">
                    <button type="button" class="ac-history-fold-btn" data-expand-history="step">
                      <span>展开更早的 ${Math.min(EXPAND_HISTORY_STEP, hiddenCount)} 条历史消息</span>
                      <span class="mono ac-history-fold-rem">(${hiddenCount})</span>
                      <span aria-hidden="true">⌃</span>
                    </button>
                    ${
                      hiddenCount > EXPAND_HISTORY_STEP
                        ? `<span class="ac-history-fold-sep" aria-hidden="true"></span><button type="button" class="ac-history-fold-all" data-expand-history="all">展开全部</button>`
                        : ''
                    }
                  </div>
                </div>
              `
              : '';
          const liveHtml = renderMsgListWithGaps(visibleLiveMsgs);
          const freshAfterClearHint =
            segments.length > 0 && liveMsgs.length === 0
              ? `<div class="ac-post-clear-hint">上下文已清空，以下发送的消息将开启全新对话段</div>`
              : '';
          return `${segmentsHtml}${foldBannerHtml}${liveHtml}${freshAfterClearHint}`;
        })()
      : (() => {
          const fmtTagList = (items, { limit = 6, cls = '', prefix = '' } = {}) => {
            if (!items.length) return '';
            const shown = items.slice(0, limit);
            const rest = items.length - shown.length;
            return `<div class="ac-welcome-tags">${shown
              .map((it) => `<span class="ac-welcome-tag ${cls}" title="${esc(it.title || it.label)}">${esc(prefix)}${esc(it.label)}</span>`)
              .join('')}${rest > 0 ? `<span class="ac-welcome-tag is-more">+${rest}</span>` : ''}</div>`;
          };
          const getRoleMcps = (rid) =>
            (Array.isArray(mcpData?.mcpServers) ? mcpData.mcpServers : []).filter(
              (s) => s && s.enabled !== false && isRoleAllowedOnMcpServer(s, rid)
            );

          if (inSubagent) {
            const subStateMeta = getSubagentStateMeta(room?.subagentState, room?.subagentSource, false);
            const isAcpSub = room?.subagentSource === 'acp_observed';
            const subEmptyTip =
              subStateMeta.state === 'running'
                ? '已派发任务，正在等待子代理输出首条执行日志…'
                : isAcpSub
                  ? '此子代理由底层 ACP 引擎自启（只读透视），可点击底部按钮转为原生子代理继续追问。'
                  : '子代理当前待命，直接输入即可沿用已有记忆继续追问。';
            return `<div class="ac-welcome-card is-subagent is-info">
              <div class="ac-welcome-title">
                <span class="ac-sub-welcome-ico">${AC_ICONS.gitBranch}</span>
                <span>${esc(room?.name || '子代理')}</span>
                <span class="ac-sub-src-badge ${isAcpSub ? 'is-acp' : 'is-native'}">${isAcpSub ? 'ACP 只读' : '原生'}</span>
              </div>
              <div class="ac-welcome-sub">${esc(subEmptyTip)}</div>
              ${
                room?.subagentSummary
                  ? `<div class="ac-welcome-meta"><div class="ac-welcome-row"><span class="ac-welcome-lbl">任务摘要</span><div class="ac-welcome-val">${esc(room.subagentSummary)}</div></div></div>`
                  : ''
              }
            </div>`;
          }

          if (inAssistant) {
            const chiefObj = rMap.get('chief') || { id: 'chief', name: '小黑', avatar: 'chief' };
            const chiefSkills = getRoleBoundSkills(chiefObj.id);
            const chiefMcps = getRoleMcps(chiefObj.id);
            const specialistRoles = roles.filter((r) => r && r.enabled !== false && r.id !== chiefObj.id);
            const modelPill = renderRoleModelPillHtml(chiefObj, { compact: true });
            return `<div class="ac-welcome-card is-info">
              <div class="ac-welcome-head">
                ${renderRoleAvatar(chiefObj, 'xl')}
                <div class="ac-welcome-head-text">
                  <div class="ac-welcome-title-row">
                    <span class="ac-welcome-title">主助理 · ${esc(chiefObj.name || '小黑')}</span>
                    ${modelPill}
                  </div>
                  <div class="ac-welcome-sub">个人与家庭中枢总管 · 跨角色任务派发、长期关注与日常跟进</div>
                </div>
              </div>
              <div class="ac-welcome-meta">
                ${
                  specialistRoles.length
                    ? `<div class="ac-welcome-row">
                        <span class="ac-welcome-lbl">可调度角色 (${specialistRoles.length})</span>
                        ${fmtTagList(
                          specialistRoles.map((r) => ({ label: r.name, title: r.roleDesc || r.desc || r.name })),
                          { limit: 8 }
                        )}
                      </div>`
                    : ''
                }
                ${
                  chiefSkills.length
                    ? `<div class="ac-welcome-row">
                        <span class="ac-welcome-lbl">已装配技能 (${chiefSkills.length})</span>
                        ${fmtTagList(
                          chiefSkills.map((sk) => ({
                            label: sk.command ? `${sk.name} (${sk.command})` : sk.name,
                            title: sk.description || sk.name,
                          })),
                          { limit: 6, cls: 'is-skill' }
                        )}
                      </div>`
                    : ''
                }
                ${
                  chiefMcps.length
                    ? `<div class="ac-welcome-row">
                        <span class="ac-welcome-lbl">已挂载服务 (${chiefMcps.length})</span>
                        ${fmtTagList(
                          chiefMcps.map((s) => ({ label: s.name || s.id, title: s.description || s.name || s.id })),
                          { limit: 6, cls: 'is-mcp' }
                        )}
                      </div>`
                    : ''
                }
                <div class="ac-welcome-row">
                  <span class="ac-welcome-lbl">主动感知范围</span>
                  <div class="ac-welcome-val">基础设施巡检 · Gmail 邮件 · 随手记 · 家庭账本 · 长期关注与待跟进</div>
                </div>
              </div>
              <div class="ac-welcome-tip">直接下达任务或输入 @ 点名协同角色 · 右侧「记忆」可随时管理长期关注、待跟进与记忆</div>
            </div>`;
          }

          if (inDm) {
            const rid = dmRole?.id || '';
            const boundSkills = rid ? getRoleBoundSkills(rid) : [];
            const boundMcps = rid ? getRoleMcps(rid) : [];
            const keywords = Array.isArray(dmRole?.keywords) ? dmRole.keywords.filter(Boolean) : [];
            const roleDesc = String(dmRole?.roleDesc || dmRole?.desc || '').trim();
            const rawDef = String(dmRole?.definition || dmRole?.systemPrompt || '').replace(/\s+/g, ' ').trim();
            const briefDef = rawDef && rawDef !== roleDesc ? (rawDef.length > 110 ? `${rawDef.slice(0, 110)}…` : rawDef) : '';
            const modelPill = dmRole ? renderRoleModelPillHtml(dmRole, { compact: true }) : '';
            return `<div class="ac-welcome-card is-info">
              <div class="ac-welcome-head">
                ${renderRoleAvatar(dmRole, 'xl')}
                <div class="ac-welcome-head-text">
                  <div class="ac-welcome-title-row">
                    <span class="ac-welcome-title">${esc(dmRole?.name || '角色')}</span>
                    ${rid ? `<span class="ac-welcome-handle mono">@${esc(rid)}</span>` : ''}
                    ${modelPill}
                  </div>
                  ${roleDesc ? `<div class="ac-welcome-sub">${esc(roleDesc)}</div>` : ''}
                </div>
              </div>
              <div class="ac-welcome-meta">
                ${
                  briefDef
                    ? `<div class="ac-welcome-row">
                        <span class="ac-welcome-lbl">工作边界</span>
                        <div class="ac-welcome-val">${esc(briefDef)}</div>
                      </div>`
                    : ''
                }
                <div class="ac-welcome-row">
                  <span class="ac-welcome-lbl">已装配技能 (${boundSkills.length})</span>
                  ${
                    boundSkills.length
                      ? fmtTagList(
                          boundSkills.map((sk) => ({
                            label: sk.command ? `${sk.name} (${sk.command})` : sk.name,
                            title: sk.description || sk.name,
                          })),
                          { limit: 6, cls: 'is-skill' }
                        )
                      : '<div class="ac-welcome-val is-muted">通用能力 · 输入 / 可调用全局指令</div>'
                  }
                </div>
                ${
                  keywords.length
                    ? `<div class="ac-welcome-row">
                        <span class="ac-welcome-lbl">擅长方向</span>
                        ${fmtTagList(
                          keywords.map((k) => ({ label: k })),
                          { limit: 6, prefix: '#' }
                        )}
                      </div>`
                    : ''
                }
                ${
                  boundMcps.length
                    ? `<div class="ac-welcome-row">
                        <span class="ac-welcome-lbl">可用 MCP (${boundMcps.length})</span>
                        ${fmtTagList(
                          boundMcps.map((s) => ({ label: s.name || s.id, title: s.description || s.name || s.id })),
                          { limit: 6, cls: 'is-mcp' }
                        )}
                      </div>`
                    : ''
                }
              </div>
              <div class="ac-welcome-tip">已启用专属长期记忆 · 直接发需求、粘贴截图或输入 / 唤起技能</div>
            </div>`;
          }

          return `<div class="ac-welcome-card is-channel is-info">
            <div class="ac-welcome-title">${renderHashLabel(room?.name || '频道', { extraCls: 'is-title' })}</div>
            <div class="ac-welcome-sub">直接发送需求由群管家派发，或输入 @ 点名协同角色</div>
            ${
              roomMembers.length
                ? `<div class="ac-welcome-meta">
                    <div class="ac-welcome-row">
                      <span class="ac-welcome-lbl">频道成员 (${roomMembers.length})</span>
                      ${fmtTagList(
                        roomMembers.map((m) => ({ label: m.name, title: m.roleDesc || m.desc || m.name })),
                        { limit: 10, prefix: '@' }
                      )}
                    </div>
                  </div>`
                : ''
            }
          </div>`;
        })();

    const activityBannerHtml = activeSubagents.length
      ? `
        <div class="ac-activity-banner">
          <span class="ac-shimmer">✦ ${esc(
            hasConcurrentSubagents
              ? `${activeSubagents.map((s) => `${s.roleName || s.senderName || s.roleId}#${s.subagentSeq || 1}`).join('、')} 执行中…`
              : `${activeSubagents[0]?.roleName || activeSubagents[0]?.senderName || activeSubagents[0]?.roleId || '小黑'} 正在回复…`
          )}</span>
        </div>
      `
      : '';

    const renderSubagentBreadcrumbHtml = () => {
      if (!inSubagent || !room) return '';
      const pRoom = parentRoom;
      const parentTitle = pRoom ? getSessionDisplayTitle(pRoom) : '父会话';
      const isAcp = room.subagentSource === 'acp_observed';
      const meta = getSubagentStateMeta(room.subagentState, room.subagentSource, false);
      const isRunning = meta.state === 'running';
      const parentId = room.parentRoomId || activeSubagentParentId || '';
      const siblings = parentId ? getSubagentsForParent(parentId) : [];
      const sibIdx = siblings.findIndex((s) => s.id === room.id);
      const hasSiblings = siblings.length > 1 && sibIdx >= 0;
      const prevSib = hasSiblings ? siblings[(sibIdx - 1 + siblings.length) % siblings.length] : null;
      const nextSib = hasSiblings ? siblings[(sibIdx + 1) % siblings.length] : null;
      const lastCompletedMsg = [...messages]
        .reverse()
        .find((m) => m && m.senderType === 'agent' && m.status === 'completed' && String(m.content || '').trim());
      const hasCompletedReply = Boolean(lastCompletedMsg);
      const alreadySynced = Boolean(
        lastCompletedMsg && syncedSubagentKeys.has(`${room.id}:${lastCompletedMsg.id}`)
      );
      const isBusy = subagentActionBusyId === room.id;

      return `
        <div class="ac-sub-breadcrumb" id="acSubagentBreadcrumb">
          <div class="ac-sub-bc-left">
            <button type="button" class="ac-sub-bc-back" id="acBtnSubagentBack" title="返回父会话「${esc(parentTitle)}」(Esc)">
              ${AC_ICONS.arrowLeft}
              <span class="ac-sub-bc-back-txt">返回「${esc(parentTitle)}」</span>
            </button>
            <span class="ac-sub-bc-sep" aria-hidden="true">/</span>
            <span class="ac-sub-bc-ico" aria-hidden="true">${AC_ICONS.gitBranch}</span>
            <span class="ac-sub-bc-name" title="${esc(room.name || '子代理')}">${esc(room.name || '子代理')}</span>
            <span class="ac-sub-src-badge ${isAcp ? 'is-acp' : 'is-native'}">${isAcp ? 'ACP 只读' : '原生'}</span>
            ${
              Number(room.reuseCount || 0) > 0
                ? `<span class="ac-sub-reuse-pill mono">复用 ×${room.reuseCount}</span>`
                : ''
            }
            <span class="ac-sub-state-pill ${meta.cls}">
              ${isRunning ? '<span class="ac-t3-dot is-running" aria-hidden="true"></span>' : ''}
              <span>${esc(meta.label)}</span>
            </span>
            ${
              hasSiblings
                ? `
              <div class="ac-sub-bc-siblings" role="group" aria-label="切换同会话子代理">
                <button type="button" class="ac-sub-bc-sib-btn" data-enter-subagent="${esc(prevSib.id)}" title="上一个：${esc(prevSib.name || '子代理')}">‹</button>
                <span class="ac-sub-bc-sib-idx mono">${sibIdx + 1}/${siblings.length}</span>
                <button type="button" class="ac-sub-bc-sib-btn" data-enter-subagent="${esc(nextSib.id)}" title="下一个：${esc(nextSib.name || '子代理')}">›</button>
              </div>
            `
                : ''
            }
          </div>
          <div class="ac-sub-bc-right">
            ${
              isRunning
                ? `<button type="button" class="ac-btn danger sm" id="acBtnSubStop" data-stop-subagent="${esc(room.id)}" ${isBusy ? 'disabled' : ''}>${AC_ICONS.stopSquare}<span>停止</span></button>`
                : ''
            }
            ${
              !isAcp && !isRunning && hasCompletedReply
                ? `<button type="button" class="ac-btn ${alreadySynced ? 'subtle' : 'primary'} sm" id="acBtnSubSyncParent" data-sync-subagent="${esc(room.id)}" ${isBusy ? 'disabled' : ''}>${alreadySynced ? `${AC_ICONS.check}<span>已同步</span>` : `${AC_ICONS.reply}<span>同步结论回父会话</span>`}</button>`
                : ''
            }
            ${
              !isAcp
                ? `<button type="button" class="ac-btn subtle sm" id="acBtnSubNewSibling" title="在父会话下新开一个独立子代理">${AC_ICONS.plus}<span>新开独立子代理</span></button>`
                : ''
            }
          </div>
        </div>
      `;
    };

    const subagentBreadcrumbHtml = renderSubagentBreadcrumbHtml();

    if (stagePartsOnly) {
      return {
        streamInnerHtml,
        subagentBarHtml,
        activityBannerHtml,
        stageCtxStripHtml,
        subagentBreadcrumbHtml,
      };
    }

    const chiefRoleObj = rMap.get('chief') || { id: 'chief', name: '小黑', avatar: 'chief' };
    const sessionDispTitle = getSessionDisplayTitle(room);
    const sessionSwitcherBtnHtml =
      inAssistant || inDm
        ? `
          <button
            type="button"
            class="ac-sess-switch-btn ${sessionPopOpen ? 'is-open' : ''}"
            id="acBtnSessionSwitch"
            aria-expanded="${String(sessionPopOpen)}"
            title="切换历史会话或查看归档箱"
          >
            <span class="ac-sess-switch-name">${esc(sessionDispTitle)}</span>
            ${room?.archived ? '<span class="ac-pill warn ac-sess-arch-pill">已归档</span>' : ''}
            <span class="ac-sess-switch-caret" aria-hidden="true">▾</span>
          </button>
        `
        : '';

    const sessionActionBtnsHtml =
      inAssistant || inDm
        ? `
          <button
            type="button"
            class="ac-btn subtle sm ac-stage-sess-btn"
            data-new-session="1"
            title="保留当前对话并新建一个空白会话"
            ${sessionActionBusy ? 'disabled' : ''}
          ><span>＋ 新会话</span></button>
          <button
            type="button"
            class="ac-btn subtle sm ac-stage-sess-btn"
            id="acBtnArchiveSession"
            title="${room?.archived ? '将当前已归档会话恢复为活跃会话' : '归档当前会话并移入归档箱'}"
            ${sessionActionBusy ? 'disabled' : ''}
          ><span>${room?.archived ? '↩ 恢复' : '📦 归档'}</span></button>
        `
        : '';

    const sessionRailToggleBtnHtml =
      inAssistant || inDm || inSubagent
        ? `
          <button
            type="button"
            class="ac-btn subtle sm ac-stage-ico-btn ac-session-rail-toggle ${sessionRailCollapsed ? 'is-collapsed' : 'is-open'}"
            id="acBtnToggleSessionRail"
            title="${sessionRailCollapsed ? '展开左侧会话列表' : '收起左侧会话列表'}"
            aria-label="${sessionRailCollapsed ? '展开左侧会话列表' : '收起左侧会话列表'}"
          >${AC_ICONS.panelLeft}</button>
        `
        : '';

    const stageHeadHtml = inSubagent
      ? `
        <div class="ac-pane-head ac-stage-head is-subagent">
          <div class="ac-stage-head-left">
            ${sessionRailToggleBtnHtml}
            ${renderRoleAvatar(subRole || { id: 'researcher', name: room?.name || '子代理' }, '')}
            <div class="ac-pane-title">
              <span class="ac-stage-role-lbl">${esc(room?.name || '子代理')}</span>
              ${
                room?.modelOverride
                  ? `<span class="ac-msg-model mono">${esc(shortModelName(room.modelOverride))}</span>`
                  : renderRoleModelPillHtml(subRole)
              }
            </div>
          </div>
          <div class="ac-stage-ctx-slot" id="acStageCtxSlot">${stageCtxStripHtml}</div>
          <div class="ac-stage-head-actions">
            ${renderStageRightToolsHtml()}
          </div>
        </div>
      `
      : inAssistant
      ? `
        <div class="ac-pane-head ac-stage-head is-assistant">
          <div class="ac-stage-head-left">
            ${sessionRailToggleBtnHtml}
            ${renderRoleAvatar({ id: 'chief', name: '小黑', avatar: 'chief' }, '')}
            <div class="ac-pane-title">
              <span class="ac-stage-role-lbl">✦ 小黑</span>
              ${sessionSwitcherBtnHtml}
              ${renderRoleModelPillHtml(chiefRoleObj)}
            </div>
          </div>
          <div class="ac-stage-ctx-slot" id="acStageCtxSlot">${stageCtxStripHtml}</div>
          <div class="ac-stage-head-actions">
            ${sessionActionBtnsHtml}
            <span class="ac-stage-act-sep" aria-hidden="true"></span>
            ${renderStageRightToolsHtml()}
          </div>
        </div>
      `
      : inDm
        ? `
        <div class="ac-pane-head ac-stage-head is-dm">
          <div class="ac-stage-head-left">
            ${sessionRailToggleBtnHtml}
            ${renderRoleAvatar(dmRole, '')}
            <div class="ac-pane-title">
              <span class="ac-stage-role-lbl">${esc(dmRole?.name || room?.name || '角色')}</span>
              ${sessionSwitcherBtnHtml}
              ${renderRoleModelPillHtml(dmRole)}
            </div>
          </div>
          <div class="ac-stage-ctx-slot" id="acStageCtxSlot">${stageCtxStripHtml}</div>
          <div class="ac-stage-head-actions">
            ${sessionActionBtnsHtml}
            <button type="button" class="ac-btn subtle sm" data-goto-role-settings="${esc(dmRole?.id || '')}">角色配置 ↗</button>
            <span class="ac-stage-act-sep" aria-hidden="true"></span>
            ${renderStageRightToolsHtml()}
          </div>
        </div>
      `
        : `
        <div class="ac-pane-head ac-stage-head">
          <div class="ac-stage-head-left">
            <div class="ac-pane-title">
              ${isSpawned ? '<span class="ac-pill indigo">✦ 派生</span>' : ''}
              ${
                isHeaderEditing
                  ? `
                  <div class="ac-channel-title-edit-wrap">
                    <span class="ac-channel-hash">#</span>
                    <input
                      id="acChannelTitleInput"
                      class="ac-input ac-inline-rename-input"
                      type="text"
                      maxlength="40"
                      value="${esc(editingHeaderDraftName)}"
                      aria-label="修改频道名称"
                    />
                  </div>
                `
                  : `
                  <button type="button" class="ac-hash-label is-title ac-channel-title-click" id="acChannelTitleText" title="点击修改频道名称">
                    <span class="ac-hash-sym">#</span>
                    <span class="ac-hash-txt">${esc(room?.name || '未选择频道')}</span>
                  </button>
                  <button type="button" class="ac-btn subtle sm ac-stage-ico-btn" id="acBtnRenameChannel" title="修改频道名称" aria-label="修改频道名称">${AC_ICONS.pencil}</button>
                `
              }
              ${room?.archived ? '<span class="ac-pill warn">已归档</span>' : ''}
            </div>
          </div>
          <div class="ac-stage-ctx-slot" id="acStageCtxSlot">${stageCtxStripHtml}</div>
          <div class="ac-stage-head-actions">
            <button type="button" class="ac-btn subtle sm ac-stage-ico-btn ${room?.pinned ? 'is-pinned' : ''}" id="acBtnPinChannel" title="${room?.pinned ? '取消置顶' : '置顶频道'}" aria-label="${room?.pinned ? '取消置顶' : '置顶频道'}">${AC_ICONS.pin}</button>
            <button type="button" class="ac-btn subtle sm ac-stage-ico-btn" id="acBtnArchiveChannel" title="${room?.archived ? '恢复活跃' : '归档频道'}" aria-label="${room?.archived ? '恢复活跃' : '归档频道'}">${AC_ICONS.archive}</button>
            <button type="button" class="ac-btn danger-subtle sm ac-stage-ico-btn" id="acBtnDisbandRoom" title="解散当前频道（历史产物完整保留）" aria-label="解散频道">${AC_ICONS.trash}</button>
            <span class="ac-stage-act-sep" aria-hidden="true"></span>
            ${renderStageRightToolsHtml()}
          </div>
        </div>
      `;

    const archivedBannerHtml = room?.archived
      ? `
        <div class="ac-archived-banner" id="acArchivedBanner">
          <span class="ac-archived-banner-txt">📦 当前正在查看已归档会话（只读存档状态，发消息或点击恢复可重新激活）</span>
          <button type="button" class="ac-btn primary sm" id="acBtnRestoreArchivedRoom">恢复为活跃会话</button>
        </div>
      `
      : '';

    const streamAnimCls = roomSwapAnimPending ? 'is-room-swapping' : '';
    const rightPaneAnimCls = rightPaneAnimPending ? 'is-pane-enter' : '';
    roomSwapAnimPending = false;
    rightPaneAnimPending = false;

    const showSessionRail = Boolean(inAssistant || inDm || inSubagent);
    const sessionRailOwnerLabel = inAssistant || parentInAssistant ? '小黑' : `${dmRole?.name || '角色'}`;
    const sessionRailHtml = showSessionRail
      ? `
        <aside
          class="ac-pane ac-pane-sessions ${sessionRailCollapsed ? 'is-collapsed' : ''}"
          id="acSessionRail"
          aria-label="会话列表"
          aria-hidden="${sessionRailCollapsed ? 'true' : 'false'}"
        >
          <div class="ac-pane-head ac-session-rail-head">
            <span class="ac-session-rail-title">${esc(sessionRailOwnerLabel)}<small>会话</small></span>
            <div class="ac-session-rail-head-acts">
              <button
                type="button"
                class="ac-rail-ico-btn is-new"
                id="acBtnRailNewSession"
                data-new-session="1"
                title="新建会话"
                aria-label="新建会话"
                ${sessionActionBusy ? 'disabled' : ''}
              >${AC_ICONS.plus}</button>
              <button
                type="button"
                class="ac-rail-ico-btn"
                id="acBtnCollapseSessionRail"
                title="收起会话列表"
                aria-label="收起会话列表"
              >${AC_ICONS.panelLeft}</button>
            </div>
          </div>
          <div class="ac-session-rail-body" id="acSessionRailBody">
            ${renderSessionPopoverInnerHtml()}
          </div>
        </aside>
      `
      : '';

    const isSubagentAcpReadonly = Boolean(inSubagent && room?.subagentSource === 'acp_observed');
    const isSubagentRunning = Boolean(inSubagent && room?.subagentState === 'running');

    return `
      <div class="ac-workbench ac-workbench-2col ${showSessionRail ? 'has-session-rail' : ''} ${showSessionRail && sessionRailCollapsed ? 'is-session-rail-collapsed' : ''} ${inspectorCollapsed ? 'inspector-collapsed is-right-collapsed' : ''}">
        ${sessionRailHtml}
        <!-- Main Conversation Stage -->
        <section class="ac-pane ac-pane-chat ${inSubagent ? 'is-subagent-stage' : ''}">
          <div id="acSubagentBreadcrumbSlot">${subagentBreadcrumbHtml}</div>
          ${stageHeadHtml}

          ${
            inAssistant || inDm
              ? `<div class="ac-session-pop ${sessionPopOpen ? 'open' : ''}" id="acSessionPop">${sessionPopOpen ? renderSessionPopoverInnerHtml() : ''}</div>`
              : ''
          }

          <div id="acSubagentSlot">${subagentBarHtml}</div>

          ${archivedBannerHtml}

          <div class="ac-stream-shell">
            <div class="ac-stream ${streamAnimCls}" id="acStream" data-room-id="${esc(activeRoomId)}">
              ${streamInnerHtml}
            </div>
            <button type="button" class="ac-scroll-bottom-btn" id="acScrollBottomBtn" aria-label="回到底部">
              <span class="ac-sb-dot" aria-hidden="true"></span>
              <span class="ac-sb-arrow" aria-hidden="true">↓</span>
              <span class="ac-sb-label">回到底部</span>
            </button>
          </div>

          <div id="acActivitySlot">${activityBannerHtml}</div>

          ${renderBtwWidgetHtml()}

          <div class="ac-composer-wrap" id="acComposerWrap">
            <div class="ac-mention-pop ${mentionOpen ? 'open' : ''}" id="acMentionPop">
              ${mentionCandidates
                .map(
                  (r, i) => `
                <button type="button" class="ac-mention-opt ${i === mentionIdx ? 'selected' : ''}" data-pick-mention="@${esc(r.name)}">
                  ${renderRoleAvatar(r, '')}
                  <div style="min-width:0;flex:1;">
                    <div style="font-size:12.5px;font-weight:650;">@${esc(r.name)} <span class="mono" style="font-size:10px;color:var(--text-muted);">(${esc(r.id)})</span></div>
                    <div style="font-size:11px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.roleDesc || r.desc || '')}</div>
                  </div>
                </button>
              `
                )
                .join('')}
            </div>

            <div class="ac-mention-pop ac-skill-pop ${skillMenuOpen ? 'open' : ''}" id="acSkillPop">
              ${renderSkillPopoverInnerHtml()}
            </div>

            <div id="acQuoteSlot">${renderQuoteBarHtml()}</div>

            <div class="ac-composer-box ${isSubagentAcpReadonly ? 'is-readonly' : ''} ${isSubagentRunning ? 'is-sub-running' : ''}">
              ${
                isSubagentAcpReadonly
                  ? `
                <div class="ac-sub-readonly-composer">
                  <div class="ac-sub-readonly-info">
                    <span class="ac-sub-src-badge is-acp">ACP 只读</span>
                    <span>此子代理由底层 ACP 引擎自启（只读透视），点击右侧按钮可带摘要转为原生子代理继续追问</span>
                  </div>
                  <button type="button" class="ac-btn primary sm" id="acBtnConvertAcpNative" data-convert-subagent="${esc(room.id)}" ${subagentActionBusyId === room.id ? 'disabled' : ''}>
                    ${AC_ICONS.gitBranch}<span>${subagentActionBusyId === room.id ? '转换中…' : '转原生子代理继续'}</span>
                  </button>
                </div>
              `
                  : `
              <div id="acComposerAttachSlot">${renderComposerAttachTrayHtml()}</div>
              <div
                class="ac-textarea ac-rich-composer ${isSubagentRunning ? 'is-disabled' : ''}"
                id="acComposer"
                contenteditable="${isSubagentRunning ? 'false' : 'true'}"
                role="textbox"
                aria-multiline="true"
                aria-disabled="${isSubagentRunning ? 'true' : 'false'}"
                spellcheck="false"
                data-placeholder="${
                  inSubagent
                    ? isSubagentRunning
                      ? `「${esc(room?.name || '子代理')}」正在运行中，等待完成或点击上方停止后可继续追问…`
                      : `继续向「${esc(room?.name || '子代理')}」追问（保留已有上下文）…`
                    : inAssistant
                      ? '向小黑发问，输入 / 使用内置指令或技能，支持粘贴截图、拖拽文件…'
                      : inDm
                        ? `与 ${esc(dmRole?.name || '角色')} 对话，输入 / 使用指令，支持粘贴截图或拖拽文件…`
                        : '输入需求，@ 点名角色、/ 调用指令与技能，支持粘贴截图或拖拽文件…'
                }"
              >${composerHtml}</div>
              <div class="ac-composer-foot">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="ac-btn subtle sm" id="acBtnAttach" ${chatUploading || isSubagentRunning ? 'disabled' : ''} title="上传图片或文件（支持拖拽和 Ctrl+V 粘贴截图）">${AC_ICONS.paperclip}<span>${chatUploading ? '上传中…' : '附件'}</span></button>
                  <input type="file" id="acFileInput" multiple hidden />
                  ${
                    inSubagent
                      ? `
                    <button type="button" class="ac-btn ${skillMenuOpen ? 'primary' : 'subtle'} sm" id="acBtnSkill" ${isSubagentRunning ? 'disabled' : ''} title="调用 /指令 与 Skill">${AC_ICONS.sparkles}<span>指令/技能</span></button>
                  `
                      : inAssistant
                        ? `
                    <button type="button" class="ac-btn ${skillMenuOpen ? 'primary' : 'subtle'} sm" id="acBtnSkill" title="调用 /指令 与 Skill">${AC_ICONS.sparkles}<span>指令/技能</span></button>
                    <button type="button" class="ac-btn subtle sm ac-btn-subagent-trigger" id="acBtnDispatchSubagent" title="派发或复用独立子代理处理子任务 (/subagent)">${AC_ICONS.gitBranch}<span>派发子代理</span></button>
                  `
                        : inDm
                          ? `
                    <button type="button" class="ac-btn ${skillMenuOpen ? 'primary' : 'subtle'} sm" id="acBtnSkill" title="调用 /指令 与 Skill">${AC_ICONS.sparkles}<span>指令/技能</span></button>
                    <button type="button" class="ac-btn subtle sm ac-btn-subagent-trigger" id="acBtnDispatchSubagent" title="派发或复用独立子代理处理子任务 (/subagent)">${AC_ICONS.gitBranch}<span>派发子代理</span></button>
                  `
                          : `
                    <button type="button" class="ac-btn subtle sm" id="acBtnAt">${AC_ICONS.atSign}<span>点名角色</span></button>
                    <button type="button" class="ac-btn ${skillMenuOpen ? 'primary' : 'subtle'} sm" id="acBtnSkill" title="调用 /指令 与 Skill">${AC_ICONS.sparkles}<span>指令/技能</span></button>
                  `
                  }
                </div>
                <button type="button" class="ac-btn primary ac-send-btn" id="acBtnSend" ${sending || isSubagentRunning ? 'disabled' : ''}>
                  <span>${sending ? '派发中…' : isSubagentRunning ? '运行中…' : inSubagent ? '追问' : '发送'}</span>${sending || isSubagentRunning ? '' : AC_ICONS.send}
                </button>
              </div>
              `
              }
            </div>
          </div>
        </section>

        <!-- Right: Persistent Collapsible Room-Differentiated Inspector (Never Unmounted, Smooth Grid Slide!) -->
        <aside class="ac-pane ac-pane-right ac-right" aria-hidden="${inspectorCollapsed ? 'true' : 'false'}">
          <div class="ac-pane-head" style="padding:8px 9px;">
            <div class="ac-seg ac-right-tabs ac-right-4tabs ${inDm || inSubagent ? 'ac-right-tabs-3' : 'ac-right-tabs-4'}" style="width:100%;">
              ${
                inAssistant
                  ? `
              <button type="button" class="ac-seg-btn ${rightTab === 'brain' ? 'active' : ''}" data-rt="brain" data-right-tab="brain">记忆${brainAttentionCount > 0 ? `(${brainAttentionCount})` : ''}</button>
              <button type="button" class="ac-seg-btn ${rightTab === 'tasks' ? 'active' : ''}" data-rt="tasks" data-right-tab="tasks">任务${todoSummary.total > 0 ? `(${todoSummary.done}/${todoSummary.total})` : ''}</button>
              <button type="button" class="ac-seg-btn ${rightTab === 'artifacts' ? 'active' : ''}" data-rt="artifacts" data-right-tab="artifacts">产物${deliverableTotal > 0 ? `(${deliverableTotal})` : ''}</button>
              <button type="button" class="ac-seg-btn ${rightTab === 'context' ? 'active' : ''}" data-rt="context" data-right-tab="context">上下文</button>
            `
                  : inDm || inSubagent
                    ? `
              <button type="button" class="ac-seg-btn ${rightTab === 'tasks' ? 'active' : ''}" data-rt="tasks" data-right-tab="tasks">任务${todoSummary.total > 0 ? `(${todoSummary.done}/${todoSummary.total})` : ''}</button>
              <button type="button" class="ac-seg-btn ${rightTab === 'artifacts' ? 'active' : ''}" data-rt="artifacts" data-right-tab="artifacts">产物${deliverableTotal > 0 ? `(${deliverableTotal})` : ''}</button>
              <button type="button" class="ac-seg-btn ${rightTab === 'context' ? 'active' : ''}" data-rt="context" data-right-tab="context">上下文</button>
            `
                    : `
              <button type="button" class="ac-seg-btn ${rightTab === 'members' ? 'active' : ''}" data-rt="members" data-right-tab="members">角色(${roomMembers.length})</button>
              <button type="button" class="ac-seg-btn ${rightTab === 'tasks' ? 'active' : ''}" data-rt="tasks" data-right-tab="tasks">任务${todoSummary.total > 0 ? `(${todoSummary.done}/${todoSummary.total})` : ''}</button>
              <button type="button" class="ac-seg-btn ${rightTab === 'artifacts' ? 'active' : ''}" data-rt="artifacts" data-right-tab="artifacts">产物${deliverableTotal > 0 ? `(${deliverableTotal})` : ''}</button>
              <button type="button" class="ac-seg-btn ${rightTab === 'context' ? 'active' : ''}" data-rt="context" data-right-tab="context">上下文</button>
            `
              }
            </div>
          </div>
          <div class="ac-right-body ${rightPaneAnimCls}">${rightHtml}</div>
        </aside>
      </div>
    `;
  }

  function renderSecretInputHtml({
    id,
    name,
    value = '',
    placeholder = '',
    ariaLabel = '',
  }) {
    const isRevealed = revealedSecretIds.has(id);
    return `
      <div class="ac-secret-field">
        <input
          type="text"
          class="ac-input mono ac-secret-input ${isRevealed ? 'is-revealed' : 'ac-secret-mask'}"
          id="${esc(id)}"
          name="${esc(name || `homenet_secret_${id}`)}"
          value="${esc(value)}"
          placeholder="${esc(placeholder)}"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="off"
          spellcheck="false"
          data-lpignore="true"
          data-1p-ignore="true"
          ${ariaLabel ? `aria-label="${esc(ariaLabel)}"` : ''}
        />
        <button
          type="button"
          class="ac-secret-eye"
          data-toggle-secret="${esc(id)}"
          title="${isRevealed ? '隐藏明文' : '显示明文'}"
          aria-label="${isRevealed ? '隐藏明文' : '显示明文'}"
        >${isRevealed ? AC_ICONS.eyeOff : AC_ICONS.eye}</button>
      </div>
    `;
  }

  function renderDailyTrendSvg(daily = [], mode = 'combo', { compact = false } = {}) {
    if (!Array.isArray(daily) || daily.length === 0) {
      return `<div style="padding:${compact ? '22px' : '28px'} 12px;text-align:center;color:var(--text-muted);font-size:12px;">所选周期内暂无每日计量数据</div>`;
    }
    const maxTok = Math.max(1, ...daily.map((d) => Number(d.totalTokens || 0)));
    const W = compact ? 640 : 760;
    const H = compact ? 164 : 208;
    const padL = 48;
    const padR = 14;
    const padT = 14;
    const padB = 24;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const n = daily.length;
    const step = plotW / n;
    const barW = Math.max(4, Math.min(26, step * 0.58));
    const labelEvery = n <= 10 ? 1 : n <= 35 ? 5 : 15;

    const gridLines = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
      const y = padT + plotH * (1 - ratio);
      const val = Math.round(maxTok * ratio);
      return `
        <line class="ac-bar-grid" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"></line>
        <text class="ac-bar-axis" x="${padL - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${esc(fmtTokens(val))}</text>
      `;
    });

    const totalPts = [];
    const cachePts = [];
    daily.forEach((d, i) => {
      const tot = Number(d.totalTokens || 0);
      const cacheR = Math.min(tot, Number(d.cacheReadTokens || 0));
      const cx = padL + i * step + step / 2;
      totalPts.push({ x: cx, y: padT + plotH - (tot / maxTok) * plotH });
      cachePts.push({ x: cx, y: padT + plotH - (cacheR / maxTok) * plotH });
    });

    const totalLineD = buildSmoothSplinePath(totalPts, padT, padT + plotH);
    const totalAreaD = `${totalLineD} L ${totalPts[totalPts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${totalPts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;
    const cacheLineD = buildSmoothSplinePath(cachePts, padT, padT + plotH);
    const cacheAreaD = `${cacheLineD} L ${cachePts[cachePts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${cachePts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

    const cols = daily.map((d, i) => {
      const tot = Number(d.totalTokens || 0);
      const cacheR = Math.min(tot, Number(d.cacheReadTokens || 0));
      const totH = Math.max(tot > 0 ? 4 : 0, (tot / maxTok) * plotH);
      const cx = totalPts[i].x;
      const x = cx - barW / 2;
      const yTot = padT + plotH - totH;
      const rx = Math.min(7, barW / 2);
      const showLabel = i === 0 || i === n - 1 || i % labelEvery === 0;
      const shortDate = String(d.date || '').slice(5);
      const delayMs = Math.min(600, i * 25);
      const hitX = padL + i * step;
      return `
        <g class="ac-day-group" data-day-idx="${i}">
          <rect x="${hitX.toFixed(1)}" y="${padT}" width="${step.toFixed(1)}" height="${plotH}" fill="transparent"></rect>
          ${
            mode === 'combo'
              ? `<rect class="ac-bar-rect" style="--bar-delay:${delayMs}ms;" x="${x.toFixed(1)}" y="${yTot.toFixed(1)}" width="${barW.toFixed(1)}" height="${totH.toFixed(1)}" rx="${rx.toFixed(1)}" fill="url(#acBarGrad)"></rect>`
              : `<circle class="ac-spline-dot" cx="${totalPts[i].x.toFixed(1)}" cy="${totalPts[i].y.toFixed(1)}" r="${n <= 14 ? 3.5 : 2.3}" fill="#007AFF" stroke="var(--ios-surface)" stroke-width="1.4"></circle>`
          }
          ${
            cacheR > 0 || n <= 14
              ? `<circle class="ac-spline-dot" cx="${cachePts[i].x.toFixed(1)}" cy="${cachePts[i].y.toFixed(1)}" r="${n <= 14 ? 3.6 : 2.2}" fill="#0EA5E9" stroke="var(--ios-surface)" stroke-width="1.4"></circle>`
              : ''
          }
          ${showLabel ? `<text class="ac-bar-axis" x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(shortDate)}</text>` : ''}
        </g>
      `;
    });

    return `
      <div class="ac-chart-stage" id="acTrendStage">
        <div class="ac-chart-wrap">
          <svg class="ac-bar-svg" id="acTrendSvg" viewBox="0 0 ${W} ${H}" role="img" aria-label="每日 Token 与缓存命中趋势">
            <defs>
              <linearGradient id="acBarGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#007AFF" stop-opacity="0.88"/>
                <stop offset="65%" stop-color="#5856D6" stop-opacity="0.46"/>
                <stop offset="100%" stop-color="#5856D6" stop-opacity="0.16"/>
              </linearGradient>
              <linearGradient id="acTotalAreaGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#007AFF" stop-opacity="0.34"/>
                <stop offset="100%" stop-color="#5856D6" stop-opacity="0.02"/>
              </linearGradient>
              <linearGradient id="acCacheAreaGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#2DD4BF" stop-opacity="0.30"/>
                <stop offset="100%" stop-color="#0EA5E9" stop-opacity="0.02"/>
              </linearGradient>
              <linearGradient id="acCacheLineGrad" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stop-color="#0EA5E9"/>
                <stop offset="100%" stop-color="#2DD4BF"/>
              </linearGradient>
            </defs>
            ${gridLines.join('')}
            ${
              mode === 'area'
                ? `<path d="${totalAreaD}" fill="url(#acTotalAreaGrad)"/><path class="ac-spline-path" d="${totalLineD}" stroke="#007AFF" stroke-width="2.4"/>`
                : ''
            }
            <path d="${cacheAreaD}" fill="url(#acCacheAreaGrad)"/>
            <path class="ac-spline-path" d="${cacheLineD}" stroke="url(#acCacheLineGrad)" stroke-width="2.2"/>
            ${cols.join('')}
          </svg>
        </div>
        <div class="ac-chart-tooltip" id="acTrendTooltip" aria-hidden="true"></div>
      </div>
    `;
  }

  function fmtShortMdHm(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
  }

  function formatProviderCurrency(cur, val) {
    const c = String(cur || '').trim().toUpperCase();
    const v = val !== undefined && val !== null && val !== '' ? String(val).trim() : '';
    if (!v) return '';
    if (c === 'CNY' || c === 'RMB') return `¥${v}`;
    if (c === 'USD') return `$${v}`;
    if (c === 'EUR') return `€${v}`;
    return c ? `${c} ${v}` : v;
  }

  function extractFamilyBalanceText(fam) {
    const bal = fam?.balance;
    if (!bal) return '';
    if (typeof bal === 'string') return bal.trim();
    if (typeof bal === 'number' && Number.isFinite(bal)) return `$${bal.toFixed(2)}`;
    if (typeof bal === 'object') {
      if (Array.isArray(bal.balanceInfos) && bal.balanceInfos.length) {
        const parts = bal.balanceInfos
          .map((b) => formatProviderCurrency(b.currency, b.totalBalance ?? b.balance ?? b.amount))
          .filter(Boolean);
        if (parts.length) return parts.join(' / ');
      }
      if (bal.label) return String(bal.label).trim();
      const rawAmt = bal.totalBalance ?? bal.remaining ?? bal.amount ?? bal.balance;
      if (rawAmt !== undefined && rawAmt !== null && rawAmt !== '') {
        return formatProviderCurrency(bal.currency || 'USD', rawAmt);
      }
    }
    return '';
  }

  function formatGptPlanLabel(plan) {
    const p = String(plan || '').trim().toLowerCase();
    if (!p) return '';
    if (p === 'free') return 'Free 免费额度';
    if (p === 'plus') return 'Plus 订阅';
    if (p === 'pro') return 'Pro 订阅';
    if (p === 'team') return 'Team';
    return p.toUpperCase();
  }

  function formatCreditsNum(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return '';
    return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  function renderFamilyQuotaCards(providerQuotas = [], { compact = false } = {}) {
    const families = Array.isArray(providerQuotas) && providerQuotas.length
      ? providerQuotas
      : [
          { family: 'gemini', name: 'Google Gemini / Antigravity', channel: 'ACP 通道', healthStatus: 'healthy', healthLabel: '运行正常' },
          { family: 'codex', name: 'OpenAI / GPT', channel: 'LiteLLM 网关', healthStatus: 'healthy', healthLabel: '网关就绪' },
          { family: 'deepseek', name: 'DeepSeek', channel: 'LiteLLM 网关', healthStatus: 'healthy', healthLabel: '运行正常' },
        ];

    return `
      <div class="ac-family-grid ${compact ? 'is-compact' : ''}">
        ${families
          .map((fam) => {
            const displayName =
              fam.family === 'codex' && /codex/i.test(String(fam.name || ''))
                ? 'OpenAI / GPT'
                : fam.name;
            const balText = extractFamilyBalanceText(fam);
            const gq = fam.gptQuota || null;
            const gqReady = Boolean(gq && (gq.status === 'ready' || gq.status === 'stale'));
            const gqWindows = gqReady && Array.isArray(gq.windows) ? gq.windows : [];
            const gqHasCredits = gqReady && (gq.unlimited || (gq.credits !== undefined && gq.credits !== null && Number.isFinite(Number(gq.credits))));
            const gqPlanLabel = gqReady ? formatGptPlanLabel(gq.plan) : '';
            const hasActiveAccess =
              Number(fam.availableModels || 0) > 0 || Boolean(balText || gqWindows.length || gqHasCredits);

            let effectiveHealth = fam.healthStatus || 'healthy';
            let effectiveLabel = fam.healthLabel || fam.status || '';
            if (fam.family === 'codex') {
              if (gqReady && (gqWindows.length > 0 || gqHasCredits)) {
                if (effectiveHealth === 'disabled') {
                  effectiveHealth = 'healthy';
                  effectiveLabel = gqPlanLabel || '额度可用';
                }
              } else if (effectiveHealth === 'disabled') {
                if (hasActiveAccess) {
                  effectiveHealth = 'healthy';
                  effectiveLabel = `可用 · ${fam.availableModels} 模型`;
                } else {
                  effectiveLabel = '待启用';
                }
              }
            }

            const healthCls =
              effectiveHealth === 'degraded'
                ? 'degraded'
                : effectiveHealth === 'drift'
                  ? 'drift'
                  : effectiveHealth === 'disabled'
                    ? 'disabled'
                    : '';
            const healthBadgeCls =
              effectiveHealth === 'healthy'
                ? 'ok'
                : effectiveHealth === 'degraded'
                  ? 'danger'
                  : effectiveHealth === 'drift'
                    ? 'warn'
                    : '';

            let bodyHtml = '';
            if (fam.family === 'gemini') {
              const oq = fam.officialQuota || {};
              const h5 = oq.fiveHour;
              const wk = oq.weekly;
              const cdSec = Number(oq.cooldownRemainingSec || 0);
              const staleTimeStr = oq.stale && oq.fetchedAt ? fmtShortMdHm(oq.fetchedAt) : '';
              if (oq.status === 'ready' && (h5 || wk)) {
                if (compact) {
                  const mkBar = (lbl, b) => {
                    const p = Math.min(100, Math.max(0, Math.round(Number(b?.remainingPct ?? 0))));
                    const t = quotaToneClass(p) || 'ok';
                    return `
                      <div class="ac-quota-meter">
                        <div class="ac-quota-meter-head">
                          <span>${esc(lbl)}</span>
                          <span class="mono"><b>${p}%</b> · ${esc(b?.resetLabel || '正常周期')}</span>
                        </div>
                        <div class="ac-bar-track"><div class="ac-bar-fill ${t}" style="width:${p}%;"></div></div>
                      </div>
                    `;
                  };
                  bodyHtml = `
                    <div class="ac-compact-quota-bars">
                      ${h5 ? mkBar('5 小时剩余', h5) : ''}
                      ${wk ? mkBar('周额度剩余', wk) : ''}
                    </div>
                  `;
                } else {
                  bodyHtml = `
                    <div class="ac-dual-rings">
                      ${h5 ? renderGeminiRingTile('5 小时剩余', h5, 'acGemRing5h') : ''}
                      ${wk ? renderGeminiRingTile('周额度剩余', wk, 'acGemRingWk') : ''}
                    </div>
                  `;
                }
              } else {
                bodyHtml = `
                  <div style="font-size:11px;color:var(--text-secondary);padding:6px 8px;border-radius:10px;background:var(--ios-surface-low);border:1px solid var(--ios-divider);">
                    ${esc(oq.reason || '点击「刷新官方额度」查询 5h 与周剩余额度')}
                  </div>
                `;
              }
              bodyHtml += `
                <div class="ac-family-stats">
                  <div><div class="ac-family-stat-k">可用模型</div><div class="ac-family-stat-v">${fam.availableModels || 0}/${fam.totalModels || 0}</div></div>
                  <div><div class="ac-family-stat-k">期间 Token</div><div class="ac-family-stat-v">${esc(fmtTokens(fam.totalTokens || 0))}</div></div>
                  <div><div class="ac-family-stat-k">请求 / 缓存</div><div class="ac-family-stat-v">${fam.requests || 0} · ${esc(fmtHitRate(fam.cacheHitRate))}</div></div>
                </div>
                <div class="ac-family-foot">
                  <div class="ac-tags">
                    ${oq.planTier ? `<span class="ac-pill indigo">${esc(oq.planTier)}</span>` : ''}
                    <span class="ac-pill blue">ACP 通道</span>
                    ${staleTimeStr ? `<span class="ac-pill mono" title="来自 12 号机缓存快照">快照 ${esc(staleTimeStr)}</span>` : ''}
                  </div>
                  ${
                    compact
                      ? `<span class="mono" style="font-size:10.5px;color:var(--text-muted);">${cdSec > 0 ? `冷却 ${cdSec}s` : staleTimeStr ? '12 机快照' : '官方只读计量'}</span>`
                      : `<button type="button" class="ac-btn subtle sm" id="acBtnRefreshGeminiQuota" ${geminiRefreshing ? 'disabled' : ''}>
                          <span class="${geminiRefreshing ? 'ac-spin' : ''}">↻</span>
                          <span>${geminiRefreshing ? '查询中…' : cdSec > 0 ? `冷却 ${cdSec}s` : '刷新官方额度'}</span>
                        </button>`
                  }
                </div>
              `;
            } else if (fam.family === 'codex') {
              const failPct = fam.requests > 0 ? Math.round(((fam.failedRequests || 0) / fam.requests) * 100) : 0;
              const staleTimeStr = gq?.status === 'stale' && gq?.fetchedAt ? fmtShortMdHm(gq.fetchedAt) : '';
              let gptQuotaHtml = '';
              if (gqReady && (gqWindows.length > 0 || gqHasCredits || gqPlanLabel)) {
                const winBarsHtml = gqWindows
                  .slice(0, 2)
                  .map((w) => {
                    const remRaw =
                      w.remainingPercent !== undefined && w.remainingPercent !== null
                        ? Number(w.remainingPercent)
                        : w.usedPercent !== undefined && w.usedPercent !== null
                          ? 100 - Number(w.usedPercent)
                          : 0;
                    const p = Math.min(100, Math.max(0, Math.round(remRaw)));
                    const t = quotaToneClass(p) || 'ok';
                    const resetStr = w.resetAt ? fmtShortMdHm(w.resetAt) : '';
                    const wLbl = w.windowLabel || w.group || '周期额度';
                    return `
                      <div class="ac-quota-meter">
                        <div class="ac-quota-meter-head">
                          <span>${esc(wLbl)}</span>
                          <span class="mono"><b>剩余 ${p}%</b>${resetStr ? ` · ${esc(resetStr)} 重置` : ''}</span>
                        </div>
                        <div class="ac-bar-track"><div class="ac-bar-fill ${t}" style="width:${p}%;"></div></div>
                      </div>
                    `;
                  })
                  .join('');

                gptQuotaHtml = `
                  <div class="ac-family-quota-banner">
                    <div class="ac-family-quota-banner-row">
                      <span class="ac-family-quota-k">${gqPlanLabel ? esc(gqPlanLabel) : '账户额度'}</span>
                      <div class="ac-tags">
                        ${
                          gq.unlimited
                            ? `<span class="ac-pill ok">无限额度</span>`
                            : gqHasCredits
                              ? `<span class="ac-pill ok mono">积分 ${esc(formatCreditsNum(gq.credits))}</span>`
                              : ''
                        }
                        ${gqPlanLabel ? `<span class="ac-pill teal">${esc(gqPlanLabel)}</span>` : ''}
                      </div>
                    </div>
                    ${winBarsHtml ? `<div class="ac-compact-quota-bars ${gqWindows.length === 1 ? 'is-single' : ''}">${winBarsHtml}</div>` : ''}
                  </div>
                `;
              } else {
                gptQuotaHtml = `
                  <div class="ac-family-quota-banner">
                    <div class="ac-family-quota-banner-row">
                      <span class="ac-family-quota-k">额度状态</span>
                      <div class="ac-tags">
                        ${
                          Number(fam.availableModels || 0) > 0
                            ? `<span class="ac-pill ok">网关已接入 · ${fam.availableModels} 可用</span>`
                            : `<span class="ac-pill">目录暂无已启用模型</span>`
                        }
                      </div>
                    </div>
                  </div>
                `;
              }

              bodyHtml = `
                ${gptQuotaHtml}
                <div class="ac-family-stats">
                  <div><div class="ac-family-stat-k">可用模型</div><div class="ac-family-stat-v">${fam.availableModels || 0}/${fam.totalModels || 0}</div></div>
                  <div><div class="ac-family-stat-k">期间 Token</div><div class="ac-family-stat-v">${esc(fmtTokens(fam.totalTokens || 0))}</div></div>
                  <div><div class="ac-family-stat-k">缓存命中率</div><div class="ac-family-stat-v">${esc(fmtHitRate(fam.cacheHitRate))}</div></div>
                </div>
                ${
                  effectiveHealth === 'degraded' || (fam.unsyncedModels || []).length > 0
                    ? `
                  <div style="font-size:11px;color:${effectiveHealth === 'degraded' ? 'var(--danger-text)' : 'var(--warn-text)'};padding:5px 8px;border-radius:9px;background:${effectiveHealth === 'degraded' ? 'var(--danger-dim)' : 'var(--warn-dim)'};border:1px solid ${effectiveHealth === 'degraded' ? 'var(--danger-border)' : 'var(--warn-border)'};">
                    ${
                      effectiveHealth === 'degraded'
                        ? `⚠ 近期失败率 ${failPct}%${fam.quotaLimitedCount ? ` · ${fam.quotaLimitedCount} 受限` : ''}`
                        : `⚠ 网关未同步：${esc((fam.unsyncedModels || []).join(', '))}`
                    }
                  </div>
                `
                    : ''
                }
                <div class="ac-family-foot">
                  <div class="ac-tags">
                    <span class="ac-pill">请求 ${fam.requests || 0}</span>
                    ${staleTimeStr ? `<span class="ac-pill mono">快照 ${esc(staleTimeStr)}</span>` : ''}
                    ${fam.failedRequests > 0 ? `<span class="ac-pill danger">失败 ${fam.failedRequests}</span>` : ''}
                    ${fam.quotaLimitedCount > 0 ? `<span class="ac-pill warn">受限 ${fam.quotaLimitedCount}</span>` : ''}
                  </div>
                  <span style="font-size:11px;color:var(--text-muted);">${(fam.boundRoleIds || []).length ? `${fam.boundRoleIds.length} 角色绑定` : '可按需分配'}</span>
                </div>
              `;
            } else {
              const bal = fam.balance || {};
              const infos = bal.status === 'ready' && Array.isArray(bal.balanceInfos) ? bal.balanceInfos : [];
              let dsBalanceBanner = '';
              if (infos.length > 0) {
                const primary = infos[0];
                const totalStr = infos
                  .map((b) => formatProviderCurrency(b.currency, b.totalBalance))
                  .filter(Boolean)
                  .join(' / ');
                const toppedStr =
                  primary.toppedUpBalance !== undefined && primary.toppedUpBalance !== null && primary.toppedUpBalance !== ''
                    ? formatProviderCurrency(primary.currency, primary.toppedUpBalance)
                    : '';
                const grantedStr =
                  primary.grantedBalance !== undefined && primary.grantedBalance !== null && primary.grantedBalance !== ''
                    ? formatProviderCurrency(primary.currency, primary.grantedBalance)
                    : '';
                const subParts = [];
                if (toppedStr) subParts.push(`充值 ${toppedStr}`);
                if (grantedStr) subParts.push(`赠送 ${grantedStr}`);
                dsBalanceBanner = `
                  <div class="ac-family-quota-banner is-balance">
                    <div class="ac-family-quota-banner-row">
                      <span class="ac-family-quota-k">可用余额</span>
                      <span class="ac-family-balance-big mono">${esc(totalStr || balText)}</span>
                    </div>
                    ${
                      subParts.length
                        ? `<div class="ac-family-balance-sub mono">${esc(subParts.join(' · '))}</div>`
                        : ''
                    }
                  </div>
                `;
              } else {
                const balHint =
                  bal.status === 'error' && bal.error
                    ? `余额查询异常：${bal.error}`
                    : '配好 12 号机 DSH 后自动同步余额';
                dsBalanceBanner = `
                  <div class="ac-family-quota-banner">
                    <div class="ac-family-quota-banner-row">
                      <span class="ac-family-quota-k">账户余额</span>
                      <span style="font-size:11px;color:var(--text-muted);">${esc(balHint)}</span>
                    </div>
                  </div>
                `;
              }

              bodyHtml = `
                ${dsBalanceBanner}
                <div class="ac-family-stats">
                  <div><div class="ac-family-stat-k">可用模型</div><div class="ac-family-stat-v">${fam.availableModels || 0}/${fam.totalModels || 0}</div></div>
                  <div><div class="ac-family-stat-k">期间 Token</div><div class="ac-family-stat-v">${esc(fmtTokens(fam.totalTokens || 0))}</div></div>
                  <div><div class="ac-family-stat-k">缓存命中率</div><div class="ac-family-stat-v">${esc(fmtHitRate(fam.cacheHitRate))}</div></div>
                </div>
                ${
                  (fam.unsyncedModels || []).length > 0
                    ? `<div style="font-size:11px;color:var(--warn-text);padding:5px 8px;border-radius:9px;background:var(--warn-dim);border:1px solid var(--warn-border);">⚠ 网关未同步：${esc((fam.unsyncedModels || []).join(', '))}</div>`
                    : ''
                }
                <div class="ac-family-foot">
                  <div class="ac-tags">
                    <span class="ac-pill">请求 ${fam.requests || 0}</span>
                    ${
                      bal.fetchedAt
                        ? `<span class="ac-pill mono">同步 ${esc(fmtShortMdHm(bal.fetchedAt))}</span>`
                        : `<span class="ac-pill teal">网关计量模式</span>`
                    }
                  </div>
                  <span style="font-size:11px;color:var(--text-muted);">${(fam.boundRoleIds || []).length ? `${fam.boundRoleIds.length} 角色绑定` : '可按需分配'}</span>
                </div>
              `;
            }

            return `
              <div class="ac-family-card ${healthCls}">
                <div class="ac-family-head">
                  <div class="ac-family-title">
                    <span class="ac-fam-svg-badge ${esc(fam.family)}">${renderFamilyBrandSvg(fam.family)}</span>
                    <span>${esc(displayName)}</span>
                  </div>
                  <span class="ac-pill ${healthBadgeCls}">${esc(effectiveLabel)}</span>
                </div>
                ${bodyHtml}
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderGwModelFormPanel() {
    if (!gwFormMode) return '';
    return `
      <form class="ac-gw-form-panel" id="acGwModelForm" autocomplete="off">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <strong style="font-size:12.5px;">${gwFormMode === 'edit' ? `✏️ 编辑网关模型（ID: ${esc(gwFormEditingId.slice(0, 12))}）` : '＋ 新增模型至 LiteLLM 网关'}</strong>
          <button type="button" class="ac-btn subtle sm" id="acBtnGwFormCancel">收起</button>
        </div>
        ${
          gwFormMode === 'add'
            ? `
          <div class="ac-gw-tpl-row">
            <span style="font-size:11px;color:var(--text-muted);font-weight:600;">快捷模板：</span>
            ${GW_MODEL_TEMPLATES.map(
              (t) => `<button type="button" class="ac-gw-tpl-btn" data-gw-tpl="${esc(t.id)}">${esc(t.label)}</button>`
            ).join('')}
          </div>
        `
            : ''
        }
        <div class="ac-form-grid">
          <div>
            <label class="ac-field-label" for="acGwModelName">模型别名 (model_name) *</label>
            <input class="ac-input mono" id="acGwModelName" name="homenet_gw_model_alias" autocomplete="off" data-lpignore="true" data-1p-ignore="true" required maxlength="128" value="${esc(gwFormDraft.modelName)}" placeholder="例如：deepseek-chat" />
          </div>
          <div>
            <label class="ac-field-label" for="acGwProviderModel">上游模型标识 (litellm_params.model) *</label>
            <input class="ac-input mono" id="acGwProviderModel" name="homenet_gw_provider_model" autocomplete="off" data-lpignore="true" data-1p-ignore="true" required maxlength="200" value="${esc(gwFormDraft.providerModel)}" placeholder="例如：deepseek/deepseek-chat" />
          </div>
          <div>
            <label class="ac-field-label" for="acGwApiBase">上游 API Base（可选）</label>
            <input class="ac-input mono" id="acGwApiBase" name="homenet_endpoint_addr_noautofill_apibase" autocomplete="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" value="${esc(gwFormDraft.apiBase)}" placeholder="https://api.deepseek.com/v1" />
          </div>
          <div>
            <label class="ac-field-label" for="acGwApiKey">上游 API Key（支持 os.environ/KEY）</label>
            ${renderSecretInputHtml({
              id: 'acGwApiKey',
              name: 'homenet_gw_upstream_cred',
              value: gwFormDraft.apiKey,
              placeholder: gwFormMode === 'edit' ? '留空则保留网关原有密钥' : '明文 Key 或 os.environ/DEEPSEEK_API_KEY',
            })}
          </div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <button type="button" class="ac-btn subtle sm" id="acBtnGwAdvToggle">${gwFormAdvancedOpen ? '▾ 收起高级参数' : '▸ 高级参数（Provider / RPM / TPM / 超时）'}</button>
          <div style="display:flex;gap:8px;">
            <button type="button" class="ac-btn subtle sm" id="acBtnGwFormCancel2">取消</button>
            <button type="submit" class="ac-btn primary sm" ${gwFormBusy ? 'disabled' : ''}>${gwFormBusy ? '同步写入中…' : gwFormMode === 'edit' ? '保存并同步至网关' : '新增并同步至网关'}</button>
          </div>
        </div>
        ${
          gwFormAdvancedOpen
            ? `
          <div class="ac-gw-adv-box">
            <div class="ac-form-grid">
              <div>
                <label class="ac-field-label" for="acGwCustomProvider">custom_llm_provider</label>
                <input class="ac-input mono" id="acGwCustomProvider" name="homenet_gw_custom_provider" autocomplete="off" value="${esc(gwFormDraft.customLlmProvider)}" placeholder="openai / deepseek / gemini" />
              </div>
              <div>
                <label class="ac-field-label" for="acGwRpm">RPM 限流</label>
                <input class="ac-input mono" id="acGwRpm" type="number" min="1" value="${esc(String(gwFormDraft.rpm ?? ''))}" placeholder="例如：60" />
              </div>
              <div>
                <label class="ac-field-label" for="acGwTpm">TPM 限流</label>
                <input class="ac-input mono" id="acGwTpm" type="number" min="1" value="${esc(String(gwFormDraft.tpm ?? ''))}" placeholder="例如：100000" />
              </div>
              <div>
                <label class="ac-field-label" for="acGwTimeout">超时时间（秒）</label>
                <input class="ac-input mono" id="acGwTimeout" type="number" min="1" max="3600" value="${esc(String(gwFormDraft.timeout ?? ''))}" placeholder="120" />
              </div>
              <div>
                <label class="ac-field-label" for="acGwBaseModel">base_model（可选）</label>
                <input class="ac-input mono" id="acGwBaseModel" name="homenet_gw_base_model" autocomplete="off" value="${esc(gwFormDraft.baseModel)}" placeholder="用于计费映射的基础模型名" />
              </div>
            </div>
          </div>
        `
            : ''
        }
      </form>
    `;
  }

  function renderRoleDonutCard(localByRole = [], localTotals = {}, days = 7, { compact = false, quotaTasks = [] } = {}) {
    const quotaAlertHtml =
      Array.isArray(quotaTasks) && quotaTasks.length > 0
        ? `
          <div class="ac-quota-mini-alert">
            <span class="ac-pill warn">⚠ ${quotaTasks.length} 项额度受限</span>
            <button type="button" class="ac-btn warn sm" data-resume-quota="${esc(quotaTasks[0].dshTaskId || quotaTasks[0].messageId)}">↻ 一键恢复</button>
          </div>
        `
        : '';

    if (!localByRole.length) {
      return `
        <div class="ac-usage-card ${compact ? 'is-compact' : ''}">
          <div class="ac-usage-card-head">
            <div class="ac-usage-card-title ac-title-with-ico">
              ${AC_ICONS.bot}
              <span>角色消耗分布</span>
              <span class="ac-pill">近 ${days} 天</span>
            </div>
            ${quotaAlertHtml}
          </div>
          <div style="padding:${compact ? '22px' : '26px'} 12px;text-align:center;color:var(--text-muted);font-size:12px;">最近 ${days} 天聊天室暂无角色调用记录</div>
        </div>
      `;
    }

    const rawTotalTok = localByRole.reduce((acc, r) => acc + Number(r.totalTokens || 0), 0);
    const denomTok = Math.max(1, rawTotalTok);
    const maxRoleTok = Math.max(1, ...localByRole.map((r) => Number(r.totalTokens || 0)));
    const radius = compact ? 42 : 54;
    const cx = compact ? 56 : 74;
    const vb = compact ? 112 : 148;
    const strokeW = compact ? 14 : 18;
    const circumference = 2 * Math.PI * radius;
    let accumOffset = 0;

    const segments = localByRole.map((r, idx) => {
      const tok = Number(r.totalTokens || 0);
      const frac = rawTotalTok > 0 ? tok / denomTok : 0;
      const pct = Math.round(frac * 1000) / 10;
      const len = tok > 0 ? Math.max(2, frac * circumference - 2) : 0;
      const color = DONUT_PALETTE[idx % DONUT_PALETTE.length];
      const segHtml =
        tok > 0
          ? `<circle class="ac-donut-seg" data-role-idx="${idx}" cx="${cx}" cy="${cx}" r="${radius}" stroke="${color}" stroke-width="${strokeW}" stroke-dasharray="${len.toFixed(1)} ${(circumference - len).toFixed(1)}" stroke-dashoffset="${(-accumOffset).toFixed(1)}"/>`
          : '';
      accumOffset += frac * circumference;
      return { r, idx, pct, color, segHtml };
    });

    return `
      <div class="ac-usage-card ${compact ? 'is-compact' : ''}" id="acRoleDonutCard">
        <div class="ac-usage-card-head">
          <div class="ac-usage-card-title ac-title-with-ico">
            ${AC_ICONS.bot}
            <span>角色消耗分布</span>
            <span class="ac-pill">近 ${days} 天</span>
          </div>
          ${quotaAlertHtml || `<span class="mono" style="font-size:10.5px;color:var(--text-muted);">均值 ${esc(fmtElapsed(localTotals.avgElapsedMs) || '—')}</span>`}
        </div>
        <div class="ac-donut-layout ${compact ? 'is-compact' : ''}">
          <div class="ac-donut-box ac-donut-wrap ${compact ? 'is-compact' : ''}">
            <svg class="ac-donut-svg" id="acRoleDonutSvg" viewBox="0 0 ${vb} ${vb}" role="img" aria-label="按角色消耗占比圆环">
              <circle cx="${cx}" cy="${cx}" r="${radius}" fill="none" stroke="var(--ios-seg-track)" stroke-width="${strokeW}"/>
              ${segments.map((s) => s.segHtml).join('')}
            </svg>
            <div class="ac-donut-center" data-default-val="${esc(fmtTokens(rawTotalTok))}" data-default-name="本室合计" data-default-sub="${localTotals.messages || 0} 次">
              <span class="ac-donut-center-val" id="acDonutCenterVal">${esc(fmtTokens(rawTotalTok))}</span>
              <span class="ac-donut-center-name" id="acDonutCenterName">本室合计</span>
              <span class="ac-donut-center-sub" id="acDonutCenterSub">${localTotals.messages || 0} 次</span>
            </div>
          </div>
          <div class="ac-role-usage-list ${compact ? 'is-compact' : ''}">
            ${segments
              .map(({ r, idx, pct, color }) => {
                const roleTok = Number(r.totalTokens || 0);
                const share = roleTok > 0 ? Math.max(4, Math.round((roleTok / maxRoleTok) * 100)) : 0;
                return `
                  <div class="ac-role-usage-row" data-role-idx="${idx}" data-role-name="${esc(r.roleName)}" data-role-pct="${pct}%" data-role-tok="${esc(fmtTokens(r.totalTokens))}">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                      <div style="display:flex;align-items:center;gap:5px;min-width:0;">
                        <span class="ac-matrix-dot" style="background:${color};"></span>
                        ${renderRoleAvatar(roles.find((x) => x.id === r.roleId) || { id: r.roleId, name: r.roleName }, 'xs')}
                        <strong style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.roleName)}</strong>
                      </div>
                      <div class="mono ac-tnum" style="font-size:10.5px;color:var(--text-secondary);white-space:nowrap;">
                        ${pct}% · ${esc(fmtTokens(r.totalTokens))}
                      </div>
                    </div>
                    <div class="ac-bar-track" style="height:4px;"><div class="ac-bar-fill" style="width:${share}%;background:${color};"></div></div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      </div>
    `;
  }

  function closeRoleAssignPopover() {
    if (!activeRoleAssignPop) return;
    const { el, anchor, onOutside, onKey, onScroll } = activeRoleAssignPop;
    activeRoleAssignPop = null;
    if (anchor) anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onScroll);
    if (el && el.parentNode) el.remove();
  }

  function openRoleAssignPopover(anchorBtn, modelId) {
    if (!anchorBtn || !modelId) return;
    if (activeRoleAssignPop && activeRoleAssignPop.anchor === anchorBtn) {
      closeRoleAssignPopover();
      return;
    }
    closeRoleAssignPopover();

    const pop = document.createElement('div');
    pop.id = 'acRoleAssignPopover';
    pop.className = 'ac-role-assign-pop';
    pop.setAttribute('role', 'menu');
    pop.setAttribute('aria-label', `将 ${modelId} 分配给角色`);

    const enabledRoles = roles.filter((r) => r && r.enabled !== false);
    const listToShow = enabledRoles.length ? enabledRoles : roles;
    pop.innerHTML = `
      <div class="ac-rap-head">
        <span>分配给角色</span>
        <span class="mono ac-rap-model" title="${esc(modelId)}">${esc(shortModelName(modelId))}</span>
      </div>
      <div class="ac-rap-list">
        ${
          listToShow.length
            ? listToShow
                .map((r) => {
                  const isBound = r.defaultModel === modelId;
                  const curLbl = r.defaultModel ? shortModelName(r.defaultModel) : '跟随全局兜底';
                  return `
                    <button
                      type="button"
                      class="ac-rap-item ${isBound ? 'is-bound' : ''}"
                      role="menuitem"
                      data-rap-role="${esc(r.id)}"
                    >
                      <span class="ac-rap-av">${renderRoleAvatar(r, 'xs')}</span>
                      <span class="ac-rap-info">
                        <span class="ac-rap-name">${esc(r.name || r.id)}</span>
                        <span class="ac-rap-cur mono">${esc(curLbl)}</span>
                      </span>
                      ${isBound ? '<span class="ac-rap-check" aria-hidden="true">✓</span>' : ''}
                    </button>
                  `;
                })
                .join('')
            : `<div class="ac-rap-empty">暂无可分配角色</div>`
        }
      </div>
    `;

    document.body.appendChild(pop);
    anchorBtn.setAttribute('aria-expanded', 'true');

    const rect = anchorBtn.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 6;
    let top = rect.bottom + gap;
    let flipUp = false;
    if (top + popRect.height > vh - 12 && rect.top - gap - popRect.height >= 12) {
      top = rect.top - gap - popRect.height;
      flipUp = true;
    }
    let left = rect.left;
    if (left + popRect.width > vw - 12) {
      left = Math.max(12, rect.right - popRect.width);
    }
    pop.style.top = `${Math.max(12, Math.round(top))}px`;
    pop.style.left = `${Math.max(12, Math.round(left))}px`;
    if (flipUp) pop.classList.add('is-flip-up');

    pop.querySelectorAll('[data-rap-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-rap-role') || '';
        closeRoleAssignPopover();
        if (rid && modelId) {
          handleSetModelBinding({ model: modelId, roleId: rid });
        }
      });
    });

    const onOutside = (ev) => {
      if (!pop.contains(ev.target) && !anchorBtn.contains(ev.target)) {
        closeRoleAssignPopover();
      }
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') closeRoleAssignPopover();
    };
    const onScroll = (ev) => {
      if (ev?.target && pop.contains(ev.target)) return;
      closeRoleAssignPopover();
    };
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    activeRoleAssignPop = { el: pop, anchor: anchorBtn, onOutside, onKey, onScroll };
  }

  async function handleToggleModelEnabled({ modelId = '', modelIds = null, enabled = true, label = '' } = {}) {
    if (togglingModelBusy) return;
    const targetIds = Array.isArray(modelIds) && modelIds.length
      ? modelIds.filter(Boolean)
      : modelId
        ? [modelId]
        : [];
    if (!targetIds.length) return;
    togglingModelBusy = true;
    try {
      const payload = Array.isArray(modelIds) && modelIds.length
        ? { modelIds: targetIds, enabled: Boolean(enabled) }
        : { modelId: targetIds[0], enabled: Boolean(enabled) };
      const res = await apiPost('/api/agent-chat/models/toggle', payload);
      if (destroyed) return;
      const targetSet = new Set(targetIds);
      const applyToggleToItem = (item) => {
        if (!item || !targetSet.has(item.id)) return item;
        return {
          ...item,
          disabled: !enabled,
          userDisabled: !enabled,
          enabled: Boolean(enabled),
          available: Boolean(enabled) ? item.gatewayBlocked ? false : true : false,
        };
      };
      const nextCatalog = Array.isArray(res?.managedModels)
        ? res.managedModels
        : Array.isArray(res?.catalog)
          ? res.catalog
          : null;
      if (nextCatalog) {
        if (usageData) usageData = { ...usageData, catalog: nextCatalog };
        models = nextCatalog;
      } else {
        if (usageData && Array.isArray(usageData.catalog)) {
          usageData = { ...usageData, catalog: usageData.catalog.map(applyToggleToItem) };
        }
        models = models.map(applyToggleToItem);
      }
      if (res?.config) {
        config = res.config;
      }
      if (usageData?.gatewayModels && Array.isArray(usageData.gatewayModels.items)) {
        usageData = {
          ...usageData,
          gatewayModels: {
            ...usageData.gatewayModels,
            items: usageData.gatewayModels.items.map((gm) =>
              gm && targetSet.has(gm.modelName) ? { ...gm, blocked: !enabled } : gm
            ),
          },
        };
      }
      syncGlobalAiSummary();
      const dispTarget = label || (targetIds.length === 1 ? shortModelName(targetIds[0]) : `${targetIds.length} 个模型`);
      toast(res?.message || (enabled ? `已启用 ${dispTarget}` : `已停用 ${dispTarget}`), 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '切换模型启停状态失败', 'danger');
    } finally {
      togglingModelBusy = false;
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  function renderUsageView() {
    if (usageLoading && !usageData) {
      return `<div class="ac-pane" style="padding:36px;text-align:center;color:var(--text-muted);">正在汇总 12 号主机模型网关计量、三大家族额度与本地聊天室统计…</div>`;
    }
    if (usageError && !usageData) {
      return `
        <div class="ac-pane" style="padding:36px;text-align:center;gap:12px;align-items:center;">
          <div style="font-size:14px;font-weight:700;color:var(--danger-text);">${esc(usageError)}</div>
          <button type="button" class="ac-btn primary" id="acBtnUsageRefresh">重试加载</button>
        </div>
      `;
    }

    const data = usageData || {};
    const gw = data.gatewayUsage || {};
    const totals = gw.totals || {};
    const localTotals = data.localUsage?.totals || {};
    const localByRole = Array.isArray(data.localUsage?.byRole) ? data.localUsage.byRole : [];
    const quotaTasks = Array.isArray(data.quotaLimitedTasks) ? data.quotaLimitedTasks : [];
    const catalog = Array.isArray(data.catalog) ? data.catalog : models;
    const gwInfo = data.gatewayModels || {};
    const gwList = Array.isArray(gwInfo.models) ? gwInfo.models : [];
    const hasKey = Boolean(data.hasModelGatewayKey ?? config?.hasModelGatewayKey);

    const gwUrl = data.gatewayUrl || config?.modelGatewayUrl || 'https://192.168.31.12:4400';
    const safeGwUrl = safeUrl(gwUrl);
    const sourceMode = data.sourceMode || 'demo';

    let gwPillCls = hasKey && gwInfo.synced ? 'ok' : sourceMode === 'live' ? 'ok' : hasKey && !gwInfo.synced ? 'danger' : 'warn';
    let gwStatusText =
      hasKey && gwInfo.synced
        ? `双向同步 · ${gwList.length} 模型`
        : hasKey && !gwInfo.synced
          ? `同步异常`
          : `待配置网关密钥`;
    if (gatewayProbe) {
      gwPillCls = gatewayProbe.ok ? 'ok' : gatewayProbe.reachable ? 'warn' : 'danger';
      if (gatewayProbe.ok) {
        gwStatusText = `${gatewayProbe.latencyMs}ms${gatewayProbe.modelCount ? ` · ${gatewayProbe.modelCount} 模型` : ''}`;
      }
    }

    const availCatalogCount = catalog.filter((m) => m.available !== false).length;
    const geminiFam = (data.providerQuotas || []).find((f) => f.family === 'gemini');
    const cdSec = Number(geminiFam?.officialQuota?.cooldownRemainingSec || 0);

    const subbarHtml = `
      <div class="ac-head-bar ac-usage-subbar">
        <div class="ac-head-left">
          <div class="ac-seg" role="tablist" aria-label="模型与额度分页">
            <button type="button" class="ac-seg-btn ${usageTab === 'quota' ? 'active' : ''}" data-usage-tab="quota">
              ${AC_ICONS.activity}
              <span>额度与用量</span>
              ${quotaTasks.length ? `<span class="ac-pill warn" style="height:16px;padding:0 5px;font-size:10px;">${quotaTasks.length}</span>` : ''}
            </button>
            <button type="button" class="ac-seg-btn ${usageTab === 'models' ? 'active' : ''}" data-usage-tab="models">
              ${AC_ICONS.layers}
              <span>模型管理</span>
              <span class="ac-tab-count mono">${availCatalogCount}/${catalog.length}</span>
            </button>
          </div>
        </div>
        <div class="ac-head-right">
          ${
            usageTab === 'models'
              ? `
            <button type="button" class="ac-btn subtle sm" id="acBtnProbeGateway" ${gatewayProbing ? 'disabled' : ''}>${gatewayProbing ? '探测中…' : `${AC_ICONS.zap}<span>测试网关</span>`}</button>
            <button type="button" class="ac-btn subtle sm" id="acBtnSyncGwModels" ${gwSyncing ? 'disabled' : ''}>
              <span class="${gwSyncing ? 'ac-spin' : ''}" style="display:inline-flex;">${AC_ICONS.refresh}</span>
              <span>${gwSyncing ? '同步中…' : '从网关同步'}</span>
            </button>
            <button type="button" class="ac-btn primary sm" id="acBtnToggleAddGwModel">${gwFormMode === 'add' ? '收起表单' : `${AC_ICONS.plus}<span>新增模型</span>`}</button>
            ${safeGwUrl ? `<a class="ac-btn subtle sm" href="${esc(safeGwUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">网关控制台 ↗</a>` : ''}
          `
              : `
            <div class="ac-seg" role="group" aria-label="统计周期">
              <button type="button" class="ac-seg-btn ${usageDays === 7 ? 'active' : ''}" data-usage-days="7">7天</button>
              <button type="button" class="ac-seg-btn ${usageDays === 30 ? 'active' : ''}" data-usage-days="30">30天</button>
              <button type="button" class="ac-seg-btn ${usageDays === 90 ? 'active' : ''}" data-usage-days="90">90天</button>
            </div>
            <button type="button" class="ac-btn subtle sm" id="acBtnRefreshGeminiQuota" ${geminiRefreshing ? 'disabled' : ''}>
              <span class="${geminiRefreshing ? 'ac-spin' : ''}">↻</span>
              <span>${geminiRefreshing ? '查询中…' : cdSec > 0 ? `冷却 ${cdSec}s` : '刷新官方额度'}</span>
            </button>
            <button type="button" class="ac-btn subtle sm" id="acBtnUsageRefresh" ${usageLoading ? 'disabled' : ''}>${usageLoading ? '刷新中…' : '↻ 刷新统计'}</button>
          `
          }
        </div>
      </div>
    `;

    // Tab 1: 🧩 模型管理 (Single-Viewport Compact Table + Anti-Autofill Key Bar)
    if (usageTab === 'models') {
      const gwByName = new Map();
      for (const gm of gwList) {
        if (gm?.modelName) gwByName.set(gm.modelName, gm);
      }

      const unifiedMap = new Map();
      for (const c of catalog) {
        const gm = gwByName.get(c.id) || null;
        const userDisabled = Boolean(c.disabled || c.userDisabled || c.enabled === false);
        const blocked = Boolean(gm?.blocked || userDisabled);
        unifiedMap.set(c.id, {
          id: c.id,
          provider: c.provider || '',
          isAcp: Boolean(c.isAcp || classifyClientModelFamily(c) === 'gemini'),
          family: c.family || classifyClientModelFamily(c),
          disabled: blocked,
          enabled: !blocked,
          available: !blocked && c.available !== false,
          reason: blocked ? (c.reason || '已停用') : (c.reason || ''),
          aliasOf: c.aliasOf || '',
          gatewaySynced: c.gatewaySynced ?? (gm ? true : null),
          gm,
        });
      }
      for (const gm of gwList) {
        if (!gm?.modelName) continue;
        if (!unifiedMap.has(gm.modelName)) {
          const blocked = Boolean(gm.blocked);
          unifiedMap.set(gm.modelName, {
            id: gm.modelName,
            provider: gm.customLlmProvider || '',
            isAcp: false,
            family: classifyClientModelFamily(gm.modelName),
            disabled: blocked,
            enabled: !blocked,
            available: !blocked,
            reason: blocked ? '已在网关停用' : '',
            aliasOf: '',
            gatewaySynced: true,
            gm,
          });
        }
      }

      const resolveModelProviderMeta = (m) => {
        const rawId = String(m?.id || '').trim();
        const slashIdx = rawId.indexOf('/');
        const idPrefix = slashIdx > 0 ? rawId.slice(0, slashIdx).trim().toLowerCase() : '';
        const shortName = slashIdx > 0 ? rawId.slice(slashIdx + 1).trim() : rawId;
        const rawProv = String(m?.provider || m?.gm?.customLlmProvider || '').trim().toLowerCase();
        const probe = idPrefix || rawProv;
        const fullLow = `${probe} ${rawId.toLowerCase()}`;

        const CATALOG_MAP = {
          antigravity: { key: 'antigravity', label: 'Antigravity', color: '#6366f1' },
          opencode: { key: 'opencode', label: 'OpenCode', color: '#0ea5e9' },
          openai: { key: 'openai', label: 'OpenAI / Codex', color: '#10b981' },
          codex: { key: 'openai', label: 'OpenAI / Codex', color: '#10b981' },
          anthropic: { key: 'anthropic', label: 'Anthropic', color: '#d97706' },
          claude: { key: 'anthropic', label: 'Anthropic', color: '#d97706' },
          gemini: { key: 'gemini', label: 'Google Gemini', color: '#3b82f6' },
          google: { key: 'gemini', label: 'Google Gemini', color: '#3b82f6' },
          vertex_ai: { key: 'gemini', label: 'Google Gemini', color: '#3b82f6' },
          deepseek: { key: 'deepseek', label: 'DeepSeek', color: '#06b6d4' },
          qwen: { key: 'qwen', label: 'Qwen', color: '#8b5cf6' },
          dashscope: { key: 'qwen', label: 'Qwen', color: '#8b5cf6' },
          zhipu: { key: 'glm', label: 'GLM', color: '#2563eb' },
          glm: { key: 'glm', label: 'GLM', color: '#2563eb' },
          bigmodel: { key: 'glm', label: 'GLM', color: '#2563eb' },
          moonshot: { key: 'kimi', label: 'Kimi', color: '#ec4899' },
          kimi: { key: 'kimi', label: 'Kimi', color: '#ec4899' },
        };
        if (probe && CATALOG_MAP[probe]) {
          return { ...CATALOG_MAP[probe], shortName };
        }
        if (/antigravity/.test(fullLow)) return { ...CATALOG_MAP.antigravity, shortName };
        if (/opencode/.test(fullLow)) return { ...CATALOG_MAP.opencode, shortName };
        if (/deepseek/.test(fullLow)) return { ...CATALOG_MAP.deepseek, shortName };
        if (/claude|anthropic/.test(fullLow)) return { ...CATALOG_MAP.anthropic, shortName };
        if (/gpt|codex|openai|o1-|o3-|o4-/.test(fullLow)) return { ...CATALOG_MAP.openai, shortName };
        if (/gemini/.test(fullLow)) return { ...CATALOG_MAP.gemini, shortName };
        if (/qwen/.test(fullLow)) return { ...CATALOG_MAP.qwen, shortName };
        if (/glm|zhipu/.test(fullLow)) return { ...CATALOG_MAP.glm, shortName };
        if (/kimi|moonshot/.test(fullLow)) return { ...CATALOG_MAP.kimi, shortName };
        if (probe) {
          const cap = probe.charAt(0).toUpperCase() + probe.slice(1);
          return { key: probe, label: cap, color: '#64748b', shortName };
        }
        return { key: 'other', label: '其他通道', color: '#64748b', shortName };
      };

      // Collapse effort-suffixed variants (e.g. gemini-4-hydrogen-low/medium/high/xhigh) into clean base models,
      // mirroring T3 Code's AntigravityProvider model-vs-thought_level capability architecture.
      const foldedMap = new Map();
      for (const m of unifiedMap.values()) {
        const parsed = parseModelEffortVariant(m.id);
        const key = parsed.baseId.toLowerCase();
        const isBare = !parsed.effortSuffix;
        if (!foldedMap.has(key)) {
          foldedMap.set(key, {
            ...m,
            id: parsed.baseId,
            preferredTargetId: isBare ? m.id : '',
            variantIds: [m.id],
            variantSet: new Set([m.id]),
            effortSet: new Set(parsed.effortSuffix ? [parsed.effortSuffix] : []),
            hasBareBase: isBare,
            hasEnabledMember: Boolean(m.enabled && !m.disabled),
            hasAvailableMember: Boolean(m.enabled && !m.disabled && m.available),
          });
          continue;
        }
        const entry = foldedMap.get(key);
        if (!entry.variantSet.has(m.id)) {
          entry.variantSet.add(m.id);
          entry.variantIds.push(m.id);
        }
        if (parsed.effortSuffix) {
          entry.effortSet.add(parsed.effortSuffix);
        }
        if (isBare) {
          entry.hasBareBase = true;
          entry.preferredTargetId = m.id;
          if (m.gm) entry.gm = m.gm;
          if (m.gatewaySynced !== null && m.gatewaySynced !== undefined) {
            entry.gatewaySynced = m.gatewaySynced;
          }
        } else if (!entry.gm && m.gm) {
          entry.gm = m.gm;
        }
        if (m.isAcp) entry.isAcp = true;
        if (m.enabled && !m.disabled) entry.hasEnabledMember = true;
        if (m.enabled && !m.disabled && m.available) entry.hasAvailableMember = true;
      }

      const allUnifiedModels = Array.from(foldedMap.values()).map((entry) => {
        const efforts = VALID_EFFORT_KEYS.filter((k) => entry.effortSet.has(k));
        let targetId = entry.preferredTargetId;
        if (!targetId) {
          const preferSuffixes = ['medium', 'high', 'low', 'xhigh', 'minimal'];
          for (const sfx of preferSuffixes) {
            const hit = entry.variantIds.find((vid) => vid.toLowerCase().endsWith(`-${sfx}`));
            if (hit) {
              targetId = hit;
              break;
            }
          }
          if (!targetId) targetId = entry.variantIds[0] || entry.id;
        }
        const enabled = entry.hasEnabledMember;
        const available = entry.hasAvailableMember;
        return {
          ...entry,
          preferredTargetId: targetId,
          efforts,
          enabled,
          disabled: !enabled,
          available,
          providerMeta: resolveModelProviderMeta({ ...entry, id: entry.id }),
        };
      });

      // Build dynamic provider filter chips in stable priority order
      const PROVIDER_ORDER = ['antigravity', 'opencode', 'gemini', 'openai', 'anthropic', 'deepseek', 'qwen', 'glm', 'kimi'];
      const providerCountsMap = new Map();
      for (const m of allUnifiedModels) {
        const pm = m.providerMeta;
        if (!providerCountsMap.has(pm.key)) {
          providerCountsMap.set(pm.key, { ...pm, count: 0 });
        }
        providerCountsMap.get(pm.key).count += 1;
      }
      const providerFilters = Array.from(providerCountsMap.values()).sort((a, b) => {
        const ia = PROVIDER_ORDER.indexOf(a.key);
        const ib = PROVIDER_ORDER.indexOf(b.key);
        if (ia >= 0 && ib >= 0) return ia - ib;
        if (ia >= 0) return -1;
        if (ib >= 0) return 1;
        return b.count - a.count || a.label.localeCompare(b.label);
      });

      const activeProviderKey =
        usageFamilyFilter === 'all' || providerCountsMap.has(usageFamilyFilter)
          ? usageFamilyFilter
          : 'all';

      const disabledTotalCount = allUnifiedModels.filter((m) => m.disabled || !m.available).length;
      const filteredModels = allUnifiedModels.filter((m) => {
        if (activeProviderKey !== 'all' && m.providerMeta.key !== activeProviderKey) return false;
        if (hideDisabledModels && (m.disabled || !m.available)) return false;
        return true;
      });

      // Group filtered models by real Provider
      const groupedByProvider = [];
      for (const pf of providerFilters) {
        const rows = filteredModels
          .filter((m) => m.providerMeta.key === pf.key)
          .sort((a, b) => a.providerMeta.shortName.localeCompare(b.providerMeta.shortName));
        if (rows.length) {
          const hasAcp = rows.some((r) => r.isAcp);
          const hasGw = rows.some((r) => !r.isAcp);
          const provModels = allUnifiedModels.filter((x) => x.providerMeta.key === pf.key);
          const allProvIds = [...new Set(provModels.flatMap((x) => (Array.isArray(x.variantIds) && x.variantIds.length ? x.variantIds : [x.id])))];
          const totalBaseInProv = provModels.length;
          const enabledInProv = provModels.filter((x) => x.enabled && x.available).length;
          groupedByProvider.push({
            provider: pf,
            rows,
            allProvIds,
            totalBaseInProv,
            enabledInProv,
            channelSummary: hasAcp && hasGw ? 'ACP + 网关' : hasAcp ? 'ACP' : '网关',
          });
        }
      }

      const renderProviderIconSmall = (provKey) => {
        if (provKey === 'antigravity' || provKey === 'gemini') return renderFamilyBrandSvg('gemini');
        if (provKey === 'openai' || provKey === 'codex') return renderFamilyBrandSvg('codex');
        if (provKey === 'deepseek') return renderFamilyBrandSvg('deepseek');
        return `<span class="ac-prov-dot is-lg" style="background:${esc(providerCountsMap.get(provKey)?.color || '#64748b')};"></span>`;
      };

      const hasAnyDbModel = filteredModels.some((m) => Boolean(m.gm?.dbModel));
      const enabledBaseForDefault = allUnifiedModels.filter((m) => m.enabled && m.available);
      const currentDefaultId = String(config?.defaultAcpModel || 'antigravity/gemini-4-neon').trim();
      const defaultSelectGroups = providerFilters
        .map((pf) => ({
          label: pf.label,
          items: enabledBaseForDefault
            .filter((m) => m.providerMeta.key === pf.key)
            .sort((a, b) => a.providerMeta.shortName.localeCompare(b.providerMeta.shortName)),
        }))
        .filter((g) => g.items.length > 0);

      const renderManagedModelRow = (m) => {
        const vIds = Array.isArray(m.variantIds) && m.variantIds.length ? m.variantIds : [m.id];
        const targetId = m.preferredTargetId || m.id;
        const isDefault = currentDefaultId === m.id || vIds.includes(currentDefaultId);
        const gm = m.gm;
        const isDeleting = gm && gwConfirmDeleteId === gm.id;
        const pm = m.providerMeta;
        const isEnabled = Boolean(m.enabled && !m.disabled);
        const upstreamHint = gm?.providerModel
          ? `${m.id} → ${gm.providerModel}${gm.apiBase ? ` (${gm.apiBase})` : ''}`
          : m.id;

        return `
          <tr class="ac-mg-row ${isEnabled && m.available ? '' : 'is-disabled-row'} ${isDefault ? 'is-default-row' : ''}">
            <td class="ac-mg-col-model">
              <div class="ac-mg-model-cell" title="${esc(upstreamHint)}">
                ${
                  isEnabled && m.available
                    ? `<button
                        type="button"
                        role="radio"
                        aria-checked="${String(isDefault)}"
                        class="ac-mg-star-radio ${isDefault ? 'is-active' : ''}"
                        ${isDefault ? 'disabled' : `data-set-default-model="${esc(targetId)}"`}
                        title="${isDefault ? '当前全局默认兜底模型' : `将 ${esc(pm.shortName)} 设为全局默认兜底模型`}"
                      >${isDefault ? '★' : '☆'}</button>`
                    : `<span class="ac-mg-star-placeholder" aria-hidden="true"></span>`
                }
                <span class="ac-mg-model-name mono">${esc(pm.shortName)}</span>
                <span class="ac-mg-chan-tag ${m.isAcp ? 'is-acp' : 'is-gw'}">${m.isAcp ? 'ACP' : '网关'}</span>
                ${isDefault ? `<span class="ac-mg-default-tag">默认兜底</span>` : ''}
                ${m.aliasOf ? `<span class="ac-mg-alias mono">→ ${esc(m.aliasOf)}</span>` : ''}
                ${isEnabled && !m.available ? `<span class="ac-pill danger" title="${esc(m.reason || '上游不可用')}">不可用</span>` : ''}
              </div>
            </td>
            <td class="ac-mg-col-switch">
              <button
                type="button"
                role="switch"
                aria-checked="${String(isEnabled)}"
                class="ac-ios-switch ${isEnabled ? 'is-on' : ''}"
                data-toggle-model-enabled="${esc(vIds.join(','))}"
                data-toggle-model-label="${esc(pm.shortName)}"
                data-next-enabled="${isEnabled ? '0' : '1'}"
                title="${isEnabled ? `点击停用 ${esc(pm.shortName)}` : `点击启用 ${esc(pm.shortName)}`}"
                ${togglingModelBusy ? 'disabled' : ''}
              ><span class="ac-ios-switch-thumb"></span></button>
            </td>
            ${
              hasAnyDbModel
                ? `
            <td class="ac-mg-col-actions">
              <div class="ac-mg-actions">
                ${
                  gm?.dbModel
                    ? isDeleting
                      ? `
                        <span class="ac-gw-del-confirm">
                          <button type="button" class="ac-btn danger sm" data-gw-delete-confirm="${esc(gm.id)}">确认删</button>
                          <button type="button" class="ac-btn subtle sm" data-gw-delete-cancel="1">取消</button>
                        </span>
                      `
                      : `
                        <button type="button" class="ac-mg-act-btn" data-gw-edit="${esc(gm.id)}">编辑</button>
                        <button type="button" class="ac-mg-act-btn is-danger" data-gw-delete-ask="${esc(gm.id)}">删除</button>
                      `
                    : ''
                }
              </div>
            </td>
            `
                : ''
            }
          </tr>
        `;
      };

      const gwConnStripHtml =
        hasKey && !gwKeyEditOpen
          ? `
            <div class="ac-gw-conn-strip">
              <div class="ac-gw-conn-left">
                <span class="ac-gw-pill ${gwPillCls}">
                  <span class="ac-dot"></span>
                  <span>${esc(gwStatusText)}</span>
                </span>
                <span class="mono ac-gw-url-badge" title="${esc(gwUrl)}">${esc(gwUrl)}</span>
                ${
                  !gwInfo.synced && gwInfo.error
                    ? `<span class="ac-pill danger" title="${esc(gwInfo.error)}">⚠ ${esc(gwInfo.error.slice(0, 36))}</span>`
                    : ''
                }
              </div>
              <div class="ac-gw-conn-right">
                <button type="button" class="ac-btn subtle sm" id="acBtnToggleGwKeyEdit">🔑 修改密钥</button>
              </div>
            </div>
          `
          : `
            <div class="ac-gw-key-bar">
              <div>
                <label class="ac-field-label" for="acGwUrlInput">模型网关地址</label>
                <input
                  type="text"
                  class="ac-input mono"
                  id="acGwUrlInput"
                  name="homenet_endpoint_addr_noautofill_gw"
                  value="${esc(gwUrl)}"
                  placeholder="https://192.168.31.12:4400"
                  autocomplete="off"
                  spellcheck="false"
                  data-lpignore="true"
                  data-1p-ignore="true"
                />
              </div>
              <div>
                <label class="ac-field-label" for="acGwKeyInput">LiteLLM Master Key（${hasKey ? '已保存，留空仅改地址' : '仅存后端 SQLite，不回传明文'}）</label>
                ${renderSecretInputHtml({
                  id: 'acGwKeyInput',
                  name: 'homenet_gw_master_cred_inline',
                  placeholder: hasKey ? '输入新 sk-... 替换密钥（留空不变）' : '输入 sk-... 管理密钥开启双向同步',
                })}
              </div>
              <div style="display:flex;align-items:center;gap:6px;">
                <button type="button" class="ac-btn primary sm" id="acBtnInlineSaveGwKey" ${gwSyncing ? 'disabled' : ''}>${gwSyncing ? '连接中…' : '保存并同步'}</button>
                ${hasKey ? `<button type="button" class="ac-btn subtle sm" id="acBtnCancelGwKeyEdit">取消</button>` : ''}
              </div>
            </div>
          `;

      const renderAutoRouterCardHtml = () => {
        const rs = getActiveRoutingStatus();
        const presets = getRoutingPresetsList();
        const activePreset = getEffectiveRoutingPreset();
        const pools = Array.isArray(rs?.pools) ? rs.pools : [];
        const tierPreview = Array.isArray(rs?.tierPreview) ? rs.tierPreview : [];

        const poolsHtml = pools.length
          ? pools
              .map((pool) => {
                const stKey = String(pool?.state || 'NORMAL').toUpperCase();
                const stMeta = ROUTING_POOL_STATE_META[stKey] || { label: stKey || '正常', cls: 'is-normal' };
                const hasPct = typeof pool?.remainingPct === 'number' && Number.isFinite(pool.remainingPct);
                const pctStr = hasPct ? `${Math.round(pool.remainingPct)}%` : '';
                const summary = String(pool?.summary || '').trim() || '状态正常';
                const modelsTip = Array.isArray(pool?.activeModels) && pool.activeModels.length
                  ? `\n可用模型：${pool.activeModels.join(', ')}`
                  : '';
                return `
                  <div class="ac-pool-item ${stMeta.cls}" title="${esc(`${pool?.label || pool?.id || ''} · ${summary}${modelsTip}`)}">
                    <div class="ac-pool-top">
                      <span class="ac-pool-dot ${stMeta.cls}" aria-hidden="true"></span>
                      <span class="ac-pool-name">${esc(pool?.label || pool?.id || '模型池')}</span>
                      <span class="ac-pool-badge ${stMeta.cls}">${esc(stMeta.label)}</span>
                      ${pctStr ? `<span class="ac-pool-pct mono">${esc(pctStr)}</span>` : ''}
                    </div>
                    <div class="ac-pool-summary">${esc(summary)}</div>
                  </div>
                `;
              })
              .join('')
          : `<div class="ac-pool-empty">正在加载四池配额与实时水位…</div>`;

        const tierChipsHtml = tierPreview.length
          ? `
            <div class="ac-tier-preview-strip" aria-label="L0–L5 分层选型实时预览">
              ${tierPreview
                .map((t) => {
                  const tierCode = String(t?.tier || '').trim();
                  const fullLbl = String(t?.label || '').trim();
                  const shortLbl = fullLbl.length > 2 ? fullLbl.slice(0, 2) : fullLbl;
                  const primaryId = String(t?.primary || '').trim();
                  const parsed = primaryId ? parseModelEffortVariant(primaryId) : null;
                  const modelShort = parsed?.baseShort || shortModelName(primaryId) || '—';
                  const effKey = String(t?.effort || '').trim().toLowerCase();
                  const effShort = effKey === 'medium' ? 'Med' : (formatThoughtShort(effKey) || effKey);
                  const tip = [
                    `${tierCode}${fullLbl ? ` ${fullLbl}` : ''}`,
                    primaryId ? `模型：${primaryId}` : '',
                    effKey ? `思考：${formatThoughtShort(effKey) || effKey}` : '',
                    t?.pool ? `池：${t.pool}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return `
                    <span class="ac-tier-chip" title="${esc(tip)}">
                      <span class="ac-tier-code mono">${esc(tierCode)}</span>
                      ${shortLbl ? `<span class="ac-tier-lbl">${esc(shortLbl)}</span>` : ''}
                      <span class="ac-tier-arrow" aria-hidden="true">→</span>
                      <span class="ac-tier-model mono">${esc(modelShort)}</span>
                      ${effShort ? `<span class="ac-tier-eff mono">· ${esc(effShort)}</span>` : ''}
                    </span>
                  `;
                })
                .join('')}
            </div>
          `
          : '';

        return `
          <div class="ac-usage-card ac-router-card">
            <div class="ac-router-head">
              <div class="ac-router-title-wrap">
                <span class="ac-router-title">✦ 智能自动路由</span>
                <span class="ac-router-sub">四池配额感知 · 思考强度解耦</span>
              </div>
              <div class="ac-seg ac-router-preset-seg" role="radiogroup" aria-label="自动路由全局策略">
                ${presets
                  .map(
                    (p) => `
                  <button
                    type="button"
                    class="ac-seg-btn ${p.id === activePreset ? 'active' : ''}"
                    data-router-preset="${esc(p.id)}"
                    aria-pressed="${String(p.id === activePreset)}"
                    title="${esc(p.shortDesc || p.label)}"
                    ${routingPresetBusy ? 'disabled' : ''}
                  >${esc(p.label)}</button>
                `
                  )
                  .join('')}
              </div>
            </div>
            <div class="ac-pool-strip">
              ${poolsHtml}
            </div>
            ${tierChipsHtml}
          </div>
        `;
      };

      return `
        <div class="ac-usage ac-usage-viewport">
          ${subbarHtml}
          ${gwConnStripHtml}
          ${renderGwModelFormPanel()}
          ${renderAutoRouterCardHtml()}

          <div class="ac-usage-card ac-models-card">
            <div class="ac-usage-card-head">
              <div class="ac-usage-card-title">
                <span class="ac-title-with-ico">${AC_ICONS.layers}<span>模型目录</span></span>
                <label class="ac-mg-default-picker" title="全局默认兜底模型（单选，未单独指定模型的角色将使用此模型）">
                  <span class="ac-mg-default-picker-lbl">★ 默认兜底</span>
                  <select id="acDefaultModelSelect" class="ac-mg-default-select mono" aria-label="全局默认兜底模型">
                    ${defaultSelectGroups
                      .map(
                        (g) => `
                      <optgroup label="${esc(g.label)}">
                        ${g.items
                          .map((m) => {
                            const tid = m.preferredTargetId || m.id;
                            const vIds = Array.isArray(m.variantIds) && m.variantIds.length ? m.variantIds : [m.id];
                            const sel = currentDefaultId === m.id || vIds.includes(currentDefaultId);
                            return `<option value="${esc(tid)}" ${sel ? 'selected' : ''}>${esc(m.providerMeta.shortName)}</option>`;
                          })
                          .join('')}
                      </optgroup>
                    `
                      )
                      .join('')}
                  </select>
                </label>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <button
                  type="button"
                  class="ac-btn ${hideDisabledModels ? 'primary' : 'subtle'} sm ac-hide-disabled-btn"
                  id="acBtnToggleHideDisabled"
                  title="切换是否隐藏已停用模型"
                >${hideDisabledModels ? '✓ 仅看已启用' : `隐藏停用${disabledTotalCount ? ` (${disabledTotalCount})` : ''}`}</button>
                <div class="ac-seg ac-prov-filter-seg" role="group" aria-label="按模型提供商过滤">
                <button type="button" class="ac-seg-btn ${activeProviderKey === 'all' ? 'active' : ''}" data-usage-family="all">全部 (${allUnifiedModels.length})</button>
                ${providerFilters
                  .map(
                    (pf) => `
                  <button type="button" class="ac-seg-btn ${activeProviderKey === pf.key ? 'active' : ''}" data-usage-family="${esc(pf.key)}">
                    <i class="ac-prov-dot" style="background:${esc(pf.color)};"></i>
                    <span>${esc(pf.label)}</span>
                    <span class="mono" style="opacity:0.7;font-size:10.5px;">${pf.count}</span>
                  </button>
                `
                  )
                  .join('')}
                </div>
              </div>
            </div>
            <div class="ac-models-table-scroll">
              <table class="ac-model-table ac-mg-table ${hasAnyDbModel ? '' : 'is-two-col'}">
                <thead>
                  <tr>
                    <th class="ac-mg-col-model">模型 <span class="ac-mg-th-hint">（点击星标单选默认兜底）</span></th>
                    <th class="ac-mg-col-switch">启用</th>
                    ${hasAnyDbModel ? `<th class="ac-mg-col-actions">管理</th>` : ''}
                  </tr>
                </thead>
                <tbody>
                  ${groupedByProvider
                    .map(
                      ({ provider, rows, allProvIds, totalBaseInProv, enabledInProv }) => `
                    <tr class="ac-model-group-row">
                      <td colspan="${hasAnyDbModel ? 3 : 2}">
                        <div class="ac-model-group-head">
                          <div class="ac-model-group-left">
                            <span class="ac-mg-prov-ic">${renderProviderIconSmall(provider.key)}</span>
                            <strong>${esc(provider.label)}</strong>
                            <span class="mono ac-model-group-cnt">${enabledInProv} / ${totalBaseInProv}</span>
                          </div>
                          <div class="ac-model-group-right">
                            <button
                              type="button"
                              class="ac-mg-batch-btn"
                              data-toggle-provider-models="${esc(allProvIds.join(','))}"
                              data-provider-label="${esc(provider.label)}"
                              data-provider-enabled="1"
                              ${togglingModelBusy || enabledInProv === totalBaseInProv ? 'disabled' : ''}
                              title="一键启用 ${esc(provider.label)} 全部模型"
                            >全开</button>
                            <button
                              type="button"
                              class="ac-mg-batch-btn"
                              data-toggle-provider-models="${esc(allProvIds.join(','))}"
                              data-provider-label="${esc(provider.label)}"
                              data-provider-enabled="0"
                              ${togglingModelBusy || enabledInProv === 0 ? 'disabled' : ''}
                              title="一键停用 ${esc(provider.label)} 全部模型"
                            >全关</button>
                          </div>
                        </div>
                      </td>
                    </tr>
                    ${rows.map(renderManagedModelRow).join('')}
                  `
                    )
                    .join('')}
                  ${
                    filteredModels.length === 0
                      ? `<tr><td colspan="${hasAnyDbModel ? 3 : 2}" style="text-align:center;color:var(--text-muted);padding:20px;">当前筛选下暂无模型</td></tr>`
                      : ''
                  }
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    }

    // Tab 2: 📈 额度与用量 (Strict Single-Viewport 2-Row Bento Grid)
    const totTokens = Number(totals.totalTokens || 0);
    const inTokens = Number(totals.inputTokens || 0);
    const outTokens = Number(totals.outputTokens || 0);
    const ioSum = Math.max(1, inTokens + outTokens);
    const inPct = Math.round((inTokens / ioSum) * 100);
    const outPct = 100 - inPct;

    const reqTotal = Number(totals.requests || 0);
    const reqOk = Number(totals.successfulRequests || 0);
    const reqFail = Number(totals.failedRequests || 0);
    const okRate = reqTotal > 0 ? Math.round((reqOk / reqTotal) * 1000) / 10 : null;
    const kpiRingR = 14;
    const kpiRingC = 2 * Math.PI * kpiRingR;
    const safeOkRate = okRate === null ? 0 : Math.min(100, Math.max(0, okRate));
    const kpiRingOff = kpiRingC * (1 - safeOkRate / 100);
    const [reqC1, reqC2] =
      okRate === null
        ? ['#64748B', '#94A3B8']
        : okRate < 85
          ? ['#F43F5E', '#EF4444']
          : okRate < 97
            ? ['#F59E0B', '#FB923C']
            : ['#34C759', '#0EA5E9'];

    // Tab 1 (Default): 额度与用量 — Clean Human-Readable Subscription Limits Board (No Cryptic KPI Cards)
    const providerQuotas = Array.isArray(data.providerQuotas) ? data.providerQuotas : [];
    const agFam = providerQuotas.find((f) => f.family === 'gemini') || {};
    const cdxFam = providerQuotas.find((f) => f.family === 'codex') || {};
    const dsFam = providerQuotas.find((f) => f.family === 'deepseek') || {};

    const fmtPctClean = (raw) => {
      const n = Math.min(100, Math.max(0, Number(raw ?? 0)));
      if (!Number.isFinite(n)) return '0%';
      const rounded = Math.round(n * 10) / 10;
      return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
    };

    const fmtResetChinese = (resetAt, resetLabel = '') => {
      if (resetAt) {
        const ts = Date.parse(resetAt);
        if (Number.isFinite(ts)) {
          const diffMs = ts - Date.now();
          if (diffMs <= 60000) {
            return '已到重置时间';
          }
          const totalMin = Math.round(diffMs / 60000);
          const days = Math.floor(totalMin / (60 * 24));
          const hours = Math.floor((totalMin % (60 * 24)) / 60);
          const mins = totalMin % 60;
          if (days >= 1) {
            return hours > 0 ? `↻ ${days} 天 ${hours} 小时后重置` : `↻ ${days} 天后重置`;
          }
          if (hours > 0) {
            return mins > 0 ? `↻ ${hours} 小时 ${mins} 分钟后重置` : `↻ ${hours} 小时后重置`;
          }
          return `↻ ${mins} 分钟后重置`;
        }
      }
      const lbl = String(resetLabel || '').trim();
      if (!lbl || lbl === '正常计费周期' || lbl === '正常周期') return '随时可用';
      return lbl.startsWith('↻') || lbl.startsWith('已到') ? lbl : `↻ ${lbl}`;
    };

    const normalizeAgPoolTitle = (rawName) => {
      const s = String(rawName || '').trim();
      if (!s) return 'Antigravity';
      if (/^gemini\b/i.test(s)) return 'Gemini Models';
      if (/claude|gpt/i.test(s)) return 'Claude & GPT Models';
      return s;
    };

    const renderQuotaTile = ({ poolName, windowBadge, remainingPct, resetText = '', accent = 'ag' }) => {
      const pctNum = Math.min(100, Math.max(0, Number(remainingPct ?? 0)));
      const tone = quotaToneClass(pctNum) || 'ok';
      return `
        <div class="ac-quota-tile is-${accent} is-tone-${tone}">
          <div class="ac-quota-tile-top">
            <span class="ac-quota-tile-name">${esc(poolName)}</span>
            ${windowBadge ? `<span class="ac-quota-win-badge">${esc(windowBadge)}</span>` : ''}
          </div>
          <div class="ac-quota-tile-metric">
            <div class="ac-quota-pct-wrap">
              <strong class="ac-quota-pct-num mono is-${tone}">${esc(fmtPctClean(pctNum))}</strong>
              <span class="ac-quota-pct-unit">剩余</span>
            </div>
            ${resetText ? `<span class="ac-quota-tile-reset mono">${esc(resetText)}</span>` : ''}
          </div>
          <div class="ac-limit-track is-striped" role="progressbar" aria-valuenow="${Math.round(pctNum)}" aria-valuemin="0" aria-valuemax="100">
            <div class="ac-limit-fill is-${tone}" style="width:${Math.max(pctNum > 0 ? 3 : 0, pctNum).toFixed(1)}%;"></div>
          </div>
        </div>
      `;
    };

    // 1. Antigravity Subscription Limits — Aligned with Official `agy usage --json` (Gemini Models & Claude/GPT pools, 5-hour + Weekly)
    const oq = data.geminiQuota || agFam.officialQuota || {};
    const agTiles = [];
    const rawGroups = Array.isArray(oq.groups) ? oq.groups : [];
    if (rawGroups.length > 0) {
      // Order Gemini Models first, then Claude & GPT Models
      const orderedGroups = [...rawGroups].sort((a, b) => {
        const aGem = /gemini/i.test(String(a?.name || a?.label || '')) ? 0 : 1;
        const bGem = /gemini/i.test(String(b?.name || b?.label || '')) ? 0 : 1;
        return aGem - bGem;
      });
      for (const g of orderedGroups) {
        if (!g || typeof g !== 'object') continue;
        const poolName = normalizeAgPoolTitle(g.label || g.name || g.title || g.group);
        if (g.fiveHour || g.weekly) {
          if (g.fiveHour) {
            const p = g.fiveHour.remainingPct ?? g.fiveHour.remainingPercent ?? (g.fiveHour.usedPercent !== undefined ? 100 - Number(g.fiveHour.usedPercent) : 0);
            agTiles.push({
              poolName,
              windowBadge: '5 小时窗口',
              remainingPct: p,
              resetText: fmtResetChinese(g.fiveHour.resetAt || g.fiveHour.resetAtUtc, g.fiveHour.resetLabel),
            });
          }
          if (g.weekly) {
            const p = g.weekly.remainingPct ?? g.weekly.remainingPercent ?? (g.weekly.usedPercent !== undefined ? 100 - Number(g.weekly.usedPercent) : 0);
            agTiles.push({
              poolName,
              windowBadge: '周额度',
              remainingPct: p,
              resetText: fmtResetChinese(g.weekly.resetAt || g.weekly.resetAtUtc, g.weekly.resetLabel),
            });
          }
        } else {
          const p =
            g.remainingPct ??
            g.remainingPercent ??
            (g.usedPercent !== undefined && g.usedPercent !== null ? 100 - Number(g.usedPercent) : 0);
          agTiles.push({
            poolName,
            windowBadge: g.windowLabel || '',
            remainingPct: p,
            resetText: fmtResetChinese(g.resetAt || g.resetAtUtc, g.resetLabel),
          });
        }
      }
    } else {
      if (oq.fiveHour) {
        agTiles.push({
          poolName: 'Gemini Models',
          windowBadge: '5 小时窗口',
          remainingPct: oq.fiveHour.remainingPct ?? oq.fiveHour.remainingPercent ?? 0,
          resetText: fmtResetChinese(oq.fiveHour.resetAt || oq.fiveHour.resetAtUtc, oq.fiveHour.resetLabel),
        });
      }
      if (oq.weekly) {
        agTiles.push({
          poolName: 'Gemini Models',
          windowBadge: '周额度',
          remainingPct: oq.weekly.remainingPct ?? oq.weekly.remainingPercent ?? 0,
          resetText: fmtResetChinese(oq.weekly.resetAt || oq.weekly.resetAtUtc, oq.weekly.resetLabel),
        });
      }
    }
    const agStaleMd = oq.stale && oq.fetchedAt ? fmtShortMdHm(oq.fetchedAt).slice(0, 5) : '';
    const agUpdatedHm = !oq.stale && oq.fetchedAt ? fmtShortMdHm(oq.fetchedAt) : '';

    // 2. Codex / OpenAI Subscription Limits (from gptQuota.windows)
    const gq = data.gptQuota || cdxFam.gptQuota || null;
    const gqReady = Boolean(gq && (gq.status === 'ready' || gq.status === 'stale'));
    const gqWindows = gqReady && Array.isArray(gq.windows) ? gq.windows : [];
    const gqPlanLabel = gqReady ? formatGptPlanLabel(gq.plan) : '';
    const gqHasCredits = Boolean(gqReady && (gq.unlimited || (gq.credits !== undefined && gq.credits !== null && Number.isFinite(Number(gq.credits)))));
    const cdxTiles = gqWindows.map((w) => {
      const remRaw =
        w.remainingPercent !== undefined && w.remainingPercent !== null
          ? Number(w.remainingPercent)
          : w.remainingPct !== undefined && w.remainingPct !== null
            ? Number(w.remainingPct)
            : w.usedPercent !== undefined && w.usedPercent !== null
              ? 100 - Number(w.usedPercent)
              : 0;
      const rawLbl = String(w.windowLabel || w.label || w.group || '月度额度').trim();
      return {
        poolName: w.group && w.group !== rawLbl ? `${w.group}` : 'Codex 订阅窗口',
        windowBadge: rawLbl,
        remainingPct: remRaw,
        resetText: fmtResetChinese(w.resetAt, w.resetLabel),
        accent: 'codex',
      };
    });

    // 3. DeepSeek Balance
    const dsBalanceText =
      extractFamilyBalanceText({ balance: data.deepseekBalance }) ||
      extractFamilyBalanceText(dsFam) ||
      '';

    return `
      <div class="ac-usage ac-quota-viewport">
        ${subbarHtml}

        <!-- Primary Section: Balanced 3-Column Bento Provider Quota Cards (Official Icons + Official Antigravity Pools) -->
        <div class="ac-limits-board">
          <section class="ac-limit-card is-antigravity">
            <div class="ac-limit-card-head">
              <div class="ac-limit-brand">
                <span class="ac-limit-brand-ic is-ag">${renderFamilyBrandSvg('gemini')}</span>
                <div class="ac-limit-brand-txt">
                  <strong>Antigravity</strong>
                  <span class="ac-limit-brand-sub">Google 官方订阅配额</span>
                </div>
              </div>
              <div class="ac-tags">
                ${
                  oq.stale
                    ? `<span class="ac-pill warn" title="来自 12 号机缓存快照">快照 ${esc(agStaleMd || '近期')} · 待刷新</span>`
                    : `<span class="ac-pill ok" title="${agUpdatedHm ? `更新于 ${esc(agUpdatedHm)}` : '实时同步'}">● 官方实时</span>`
                }
              </div>
            </div>
            <div class="ac-quota-tile-grid ${agTiles.length >= 3 ? 'is-grid2' : ''}">
              ${
                agTiles.length
                  ? agTiles.map((t) => renderQuotaTile({ ...t, accent: 'ag' })).join('')
                  : `<div class="ac-limit-empty">${esc(oq.reason || '点击右上「刷新官方额度」获取 5 小时与周剩余额度')}</div>`
              }
            </div>
          </section>

          <section class="ac-limit-card is-codex">
            <div class="ac-limit-card-head">
              <div class="ac-limit-brand">
                <span class="ac-limit-brand-ic is-cdx">${renderFamilyBrandSvg('codex')}</span>
                <div class="ac-limit-brand-txt">
                  <strong>Codex</strong>
                  <span class="ac-limit-brand-sub">${esc(gqPlanLabel || 'OpenAI 订阅通道')}</span>
                </div>
              </div>
              ${
                gqHasCredits
                  ? `<span class="ac-pill ok mono">${gq.unlimited ? '无限额度' : `积分 ${esc(formatCreditsNum(gq.credits))}`}</span>`
                  : ''
              }
            </div>
            <div class="ac-quota-tile-grid">
              ${
                cdxTiles.length
                  ? cdxTiles.map((t) => renderQuotaTile(t)).join('')
                  : `<div class="ac-limit-empty">${gqReady ? '额度状态正常' : '暂未读取到 Codex 订阅窗口'}</div>`
              }
            </div>
            ${
              gqReady
                ? `<div class="ac-limit-foot"><span>OpenAI OAuth 订阅</span><span class="mono">${gq.stale ? '缓存快照' : '自动同步'}</span></div>`
                : ''
            }
          </section>

          <section class="ac-limit-card is-deepseek">
            <div class="ac-limit-card-head">
              <div class="ac-limit-brand">
                <span class="ac-limit-brand-ic is-ds">${renderFamilyBrandSvg('deepseek')}</span>
                <div class="ac-limit-brand-txt">
                  <strong>DeepSeek</strong>
                  <span class="ac-limit-brand-sub">API 账户余额</span>
                </div>
              </div>
              <span class="ac-pill ${dsBalanceText ? 'ok' : ''}">${dsBalanceText ? '按量计费' : '待同步'}</span>
            </div>
            <div class="ac-balance-stage">
              <div class="ac-balance-hero">
                <span class="ac-balance-val mono">${esc(dsBalanceText || '—')}</span>
                <span class="ac-balance-sub">${dsBalanceText ? '当前可用账户余额' : '暂未获取到账户余额'}</span>
              </div>
              <div class="ac-balance-note">日常对话默认优先走订阅通道，仅在显式选用 API 模型时消耗余额</div>
            </div>
          </section>
        </div>

        <!-- Secondary Row: Human-Readable Trend & Role Consumption -->
        <div class="ac-quota-split">
          <div class="ac-usage-card is-compact">
            <div class="ac-usage-card-head">
              <div class="ac-usage-card-title">
                <span>近期调用趋势</span>
                ${gw.period?.start ? `<span class="ac-pill mono">${esc(gw.period.start)} ~ ${esc(gw.period.end || '')}</span>` : ''}
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <div class="ac-chart-legend">
                  <span><i class="ac-ctx-dot" style="background:var(--accent);"></i>总用量</span>
                  <span><i class="ac-ctx-dot" style="background:var(--teal);"></i>缓存命中</span>
                </div>
                <div class="ac-seg" role="group" aria-label="趋势图视图">
                  <button type="button" class="ac-seg-btn ${usageTrendMode === 'combo' ? 'active' : ''}" data-trend-mode="combo">柱线</button>
                  <button type="button" class="ac-seg-btn ${usageTrendMode === 'area' ? 'active' : ''}" data-trend-mode="area">面积</button>
                </div>
              </div>
            </div>
            ${renderDailyTrendSvg(gw.daily, usageTrendMode, { compact: true })}
          </div>

          ${renderRoleDonutCard(localByRole, localTotals, usageDays, { compact: true, quotaTasks })}
        </div>
      </div>
    `;
  }

  function renderRolesMasterDetail() {
    const activeRoleId = getActiveSelectedRoleId();
    const roleObj = roles.find((r) => r.id === activeRoleId) || null;
    const draft = roleObj ? ensureRoleDetailDraft(roleObj) : null;

    const q = roleSearchQuery.trim().toLowerCase();
    const filteredRoles = roles.filter((r) => {
      if (!q) return true;
      return (
        String(r.name || '').toLowerCase().includes(q) ||
        String(r.id || '').toLowerCase().includes(q) ||
        String(r.roleDesc || r.desc || '').toLowerCase().includes(q)
      );
    });

    const listRowsHtml = filteredRoles.length
      ? filteredRoles
          .map((r) => {
            const isSel = r.id === activeRoleId;
            const isEnabled = r.enabled !== false;
            const modelLbl = shortModelName(r.model || r.defaultModel || 'dsh-auto');
            return `
              <button
                type="button"
                class="ac-role-list-item ${isSel ? 'active' : ''}"
                data-select-role="${esc(r.id)}"
                title="${esc(`${r.name} (@${r.id})`)}"
              >
                ${renderRoleAvatar(r, 'sm')}
                <div class="ac-role-list-main">
                  <div class="ac-role-list-top">
                    <span class="ac-role-list-name">${esc(r.name)}</span>
                    <span class="ac-role-list-id mono">@${esc(r.id)}</span>
                  </div>
                  <div class="ac-role-list-bot">
                    <span class="ac-role-model-chip mono">${esc(modelLbl)}</span>
                    ${r.isSteward ? '<span class="ac-role-mini-tag indigo">总管</span>' : ''}
                    ${r.isReviewer ? '<span class="ac-role-mini-tag ok">EGM</span>' : ''}
                  </div>
                </div>
                <span class="ac-role-status-dot ${isEnabled ? 'on' : 'off'}" title="${isEnabled ? '已启用' : '已停用'}"></span>
              </button>
            `;
          })
          .join('')
      : `<div class="ac-roles-list-empty">${q ? '未找到匹配角色' : '暂无角色，请点击右上新增'}</div>`;

    let editorHtml = `<div class="ac-roles-editor-empty">请从左侧选择一个角色，或点击「+ 新增角色」创建</div>`;
    if (roleObj && draft) {
      const normalizedDraftModel =
        draft.model && draft.model !== 'dsh-auto'
          ? parseModelEffortVariant(draft.model).baseId
          : draft.model || 'dsh-auto';
      const dedupedActiveModels = dedupeBaseModels(
        models.filter((m) => m.available !== false && !m.disabled && !m.userDisabled && m.enabled !== false)
      );
      const modelOpts = [
        { id: 'dsh-auto', label: '跟随全局兜底模型 (dsh-auto)' },
        ...dedupedActiveModels.map((m) => ({
          id: m.id,
          label: `${m.shortName}${m.provider ? ` · ${m.provider}` : ''}`,
        })),
      ];
      if (normalizedDraftModel && normalizedDraftModel !== 'dsh-auto' && !modelOpts.some((o) => o.id === normalizedDraftModel)) {
        modelOpts.push({ id: normalizedDraftModel, label: `${shortModelName(normalizedDraftModel)} (已停用)` });
      }

      const parsedKeywords = String(draft.keywordsText || '')
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const joinedChannels = rooms.filter(
        (rm) => !isAssistantRoom(rm) && Array.isArray(rm.members) && rm.members.includes(roleObj.id)
      );
      const backRoomObj = returnRoomId ? rooms.find((rm) => rm.id === returnRoomId) : null;
      const isChief = roleObj.id === 'chief' || Boolean(roleObj.isSteward);

      editorHtml = `
        <div class="ac-re-head">
          <div class="ac-re-head-left">
            ${
              returnRoomId
                ? `<button type="button" class="ac-btn subtle sm" id="acBtnRoleBackChannel">${esc(backRoomObj && !isAssistantRoom(backRoomObj) ? `← 返回 #${backRoomObj.name}` : '← 返回频道')}</button>`
                : ''
            }
            <div class="ac-re-hero">
              ${renderRoleAvatar({ ...roleObj, name: draft.name || roleObj.name, avatar: draft.avatar }, 'lg')}
              <div style="min-width:0;">
                <div class="ac-re-hero-title">
                  <span id="acRdPreviewName">${esc(draft.name || roleObj.name)}</span>
                  <span class="mono" style="font-size:11px;color:var(--accent-text);">@${esc(roleObj.id)}</span>
                  ${roleObj.builtin ? '<span class="ac-pill">内置</span>' : '<span class="ac-pill teal">自建</span>'}
                  ${roleObj.isSteward ? '<span class="ac-pill indigo">总管</span>' : ''}
                  ${roleObj.isReviewer ? '<span class="ac-pill ok">EGM</span>' : ''}
                  <span class="ac-pill ${draft.enabled ? 'ok' : 'warn'}">${draft.enabled ? '已启用' : '已停用'}</span>
                </div>
              </div>
            </div>
          </div>
          <div class="ac-re-head-actions">
            <button type="button" class="ac-btn subtle sm" data-studio-at="@${esc(draft.name || roleObj.name)}">去聊天室 @测试 ↗</button>
            <button type="button" class="ac-btn primary sm" id="acBtnSaveRoleDetail" ${roleDetailSaving ? 'disabled' : ''}>
              ${roleDetailSaving ? '保存中…' : '保存角色配置'}
            </button>
          </div>
        </div>

        <div class="ac-re-grid">
          <div class="ac-re-col">
            <div class="ac-re-row-2 ac-re-row-align-top">
              <div>
                <label class="ac-field-label" for="acRdName">角色名称</label>
                <input class="ac-input" id="acRdName" name="homenet_role_name" autocomplete="off" maxlength="32" value="${esc(draft.name)}" placeholder="例如：开发员 / 夜巡员" />
              </div>
              <div>
                <label class="ac-field-label" for="acRdModel" ${isChief ? 'title="总管最低保底 gemini-4-neon · high"' : ''}>绑定默认模型${isChief ? ' · 保底 high' : ''}</label>
                <select class="ac-input" id="acRdModel">
                  ${modelOpts
                    .map(
                      (opt) =>
                        `<option value="${esc(opt.id)}" ${(normalizedDraftModel || 'dsh-auto') === opt.id ? 'selected' : ''}>${esc(opt.label)}</option>`
                    )
                    .join('')}
                </select>
              </div>
            </div>

            <div>
              <label class="ac-field-label" for="acRdDesc">职责定位</label>
              <input class="ac-input" id="acRdDesc" name="homenet_role_desc" autocomplete="off" maxlength="500" value="${esc(draft.desc)}" placeholder="一句话说明该角色负责哪类问题" />
            </div>

            <div>
              <label class="ac-field-label" for="acRdDef">系统提示词</label>
              <textarea class="ac-input ac-re-textarea" id="acRdDef" rows="3" maxlength="500" placeholder="描述角色思考风格、输出格式与复核规范…">${esc(draft.definition)}</textarea>
            </div>

            <div>
              <label class="ac-field-label" for="acRdKeywords">路由触发关键词（逗号或空格分隔）</label>
              <input class="ac-input" id="acRdKeywords" name="homenet_role_keywords" autocomplete="off" value="${esc(draft.keywordsText)}" placeholder="例如：pve, 虚拟机, 巡检, 证书, waf" />
              <div class="ac-re-kw-preview" id="acRdKeywordsPreview">
                ${
                  parsedKeywords.length
                    ? `${parsedKeywords.slice(0, 7).map((k) => renderHashLabel(k, { tone: 'indigo' })).join('')}${parsedKeywords.length > 7 ? `<span class="ac-pill">+${parsedKeywords.length - 7}</span>` : ''}`
                    : `<span style="font-size:11px;color:var(--text-muted);">未设置关键词</span>`
                }
              </div>
            </div>

            <div class="ac-re-skills-box">
              <div class="ac-re-channels-head">
                <span class="ac-title-with-ico">${AC_ICONS.zap}<span>角色专属技能 (Skills)</span><span class="ac-pill indigo">${getRoleBoundSkills(roleObj.id).length}</span></span>
                <div style="display:flex;align-items:center;gap:5px;">
                  <button type="button" class="ac-btn primary sm" id="acBtnRoleOpenSkillPool" data-role-id="${esc(roleObj.id)}">+ 从 Skill 池选择</button>
                  <button type="button" class="ac-btn subtle sm" id="acBtnRoleOpenSkillCenter">管理中心 ↗</button>
                </div>
              </div>
              ${(() => {
                const bound = getRoleBoundSkills(roleObj.id);
                if (!bound.length) {
                  return `<div class="ac-role-skill-empty">暂未装配 Skill，点击「+ 从 Skill 池选择」按分类勾选</div>`;
                }
                return `
                  <div class="ac-role-skill-cards">
                    ${bound
                      .map((sk) => {
                        const catMeta = getSkillCategoryMeta(sk.category);
                        const descText = sk.description || sk.instruction || '已装配给当前角色';
                        return `
                          <div class="ac-role-skill-card" title="${esc(descText)}">
                            <div class="ac-role-skill-card-head">
                              <span class="ac-sk-cat-tag is-${esc(catMeta.tone)} is-xs">${esc(catMeta.label)}</span>
                              <span class="ac-role-skill-card-name">${esc(sk.name)}</span>
                              ${sk.command ? `<span class="ac-skill-cmd-pill mono">${esc(sk.command)}</span>` : ''}
                              <button type="button" class="ac-role-skill-card-x" data-role-unbind-skill="${esc(sk.id)}" data-role-id="${esc(roleObj.id)}" title="移出该技能" aria-label="移出 Skill">×</button>
                            </div>
                            <div class="ac-role-skill-card-desc">${esc(descText)}</div>
                          </div>
                        `;
                      })
                      .join('')}
                  </div>
                `;
              })()}
            </div>

            <div class="ac-re-mcp-box">
              <div class="ac-re-channels-head">
                ${(() => {
                  const mcpServers = Array.isArray(mcpData?.mcpServers) ? mcpData.mcpServers : [];
                  const authorizedCount = mcpServers.filter((s) => isRoleAllowedOnMcpServer(s, roleObj.id)).length;
                  return `<span class="ac-title-with-ico">${AC_ICONS.wrench}<span>已接入 MCP 工具</span><span class="ac-pill ${authorizedCount > 0 ? 'ok' : ''}">${authorizedCount}/${mcpServers.length}</span></span>`;
                })()}
                <button type="button" class="ac-btn subtle sm" id="acBtnRoleOpenMcpCenter">管理 MCP ↗</button>
              </div>
              ${(() => {
                const mcpServers = Array.isArray(mcpData?.mcpServers) ? mcpData.mcpServers : [];
                if (!mcpServers.length) {
                  return `<div class="ac-role-skill-empty">${mcpLoading ? '正在加载已安装的 MCP 服务…' : '暂无已安装 MCP 服务，点击「管理 MCP ↗」查看'}</div>`;
                }
                return `
                  <div class="ac-role-mcp-chips">
                    ${mcpServers
                      .map((srv) => {
                        const allowed = isRoleAllowedOnMcpServer(srv, roleObj.id);
                        const isOnline = ['online', 'ready', 'active'].includes(String(srv.status || '').toLowerCase());
                        const isWarn = ['degraded', 'warn', 'partial'].includes(String(srv.status || '').toLowerCase());
                        const dotCls = isOnline ? 'is-online' : isWarn ? 'is-warn' : 'is-offline';
                        const isSaving = mcpSavingServerId === srv.id;
                        if (srv.editableRoles) {
                          return `
                            <button
                              type="button"
                              class="ac-role-mcp-pill ${allowed ? 'is-allowed' : ''}"
                              data-role-toggle-mcp="${esc(srv.id)}"
                              data-role-id="${esc(roleObj.id)}"
                              ${isSaving ? 'disabled' : ''}
                              title="${esc(allowed ? `点击取消「${roleObj.name}」的 ${srv.name} 授权` : `点击为「${roleObj.name}」接入 ${srv.name}`)}"
                            >
                              <span class="ac-mcp-dot ${dotCls}"></span>
                              <span class="ac-role-mcp-pill-name">${esc(srv.name)}</span>
                              <span class="ac-role-mcp-pill-mark">${isSaving ? '…' : allowed ? '✓' : '+'}</span>
                            </button>
                          `;
                        }
                        return `
                          <span
                            class="ac-role-mcp-pill is-readonly ${allowed ? 'is-allowed' : ''}"
                            title="${esc(`${srv.name} · 由 12 机安全策略托管（${allowed ? '当前角色已授权' : '当前角色未授权'}）`)}"
                          >
                            <span class="ac-mcp-dot ${dotCls}"></span>
                            <span class="ac-role-mcp-pill-name">${esc(srv.name)}</span>
                            <span class="ac-role-mcp-pill-lock">${allowed ? '✓ 托管' : '🔒'}</span>
                          </span>
                        `;
                      })
                      .join('')}
                  </div>
                `;
              })()}
            </div>

            <label class="ac-rd-switch-row is-compact">
              <input type="checkbox" id="acRdEnabled" ${draft.enabled ? 'checked' : ''} />
              <span>启用该角色</span>
            </label>
          </div>

          <div class="ac-re-col">
            <div class="ac-rd-section-title">角色外观 · 19 款罗小黑</div>
            <div class="ac-rd-avatar-box is-compact">
              ${renderAvatarPickerGrid(
                draft.avatar,
                'data-rd-pick-avatar',
                '',
                roleDetailAvatarGroup,
                'data-rd-avatar-group',
                { gridCls: 'is-compact-5', avatarSize: 'md' }
              )}
            </div>

            <div class="ac-re-channels-box">
              <div class="ac-re-channels-head">
                <span>已加入的频道</span>
                <span class="ac-pill indigo">${joinedChannels.length} 个</span>
              </div>
              ${
                joinedChannels.length
                  ? `
                <div class="ac-rd-channels-list">
                  ${joinedChannels
                    .slice(0, 8)
                    .map(
                      (rm) => `
                    <button type="button" class="ac-hash-label is-clickable" data-rd-jump-room="${esc(rm.id)}">
                      <span class="ac-hash-sym">#</span>
                      <span class="ac-hash-txt">${esc(rm.name)}</span>
                      <span class="ac-hash-arrow">↗</span>
                    </button>
                  `
                    )
                    .join('')}
                </div>
              `
                  : `<div style="font-size:11px;color:var(--text-muted);">暂未加入频道</div>`
              }
            </div>
          </div>
        </div>
        <div id="acRoleMemoryHost" data-role-id="${esc(roleObj.id)}" data-role-name="${esc(draft.name || roleObj.name)}" style="margin-top:14px;"></div>
      `;
    }

    return `
      <div class="ac-roles-md">
        <aside class="ac-pane ac-roles-list-pane" aria-label="角色列表">
          <div class="ac-roles-list-head">
            <input
              type="text"
              class="ac-input ac-roles-search"
              id="acRoleSearchInput"
              name="homenet_role_filter_query"
              autocomplete="off"
              value="${esc(roleSearchQuery)}"
              placeholder="搜索角色名 / @id…"
              aria-label="搜索角色"
            />
            <button type="button" class="ac-btn primary sm" id="acBtnNewRole">+ 新增角色</button>
          </div>
          <div class="ac-roles-list-scroll" id="acRolesListScroll">
            ${listRowsHtml}
          </div>
        </aside>

        <section class="ac-pane ac-role-editor-pane" id="acRoleDetailPage" aria-label="角色编辑工作台">
          ${editorHtml}
        </section>
      </div>
    `;
  }

  function renderSkillsMasterDetail() {
    const categories = getOrderedSkillCategories(skillsList);
    if (
      skillsCategoryFilter !== 'all' &&
      !categories.some((c) => c.id === skillsCategoryFilter)
    ) {
      skillsCategoryFilter = 'all';
    }

    const q = skillsSearchQuery.trim().toLowerCase();
    const filtered = skillsList.filter((sk) => {
      const skCat = String(sk.category || 'general').trim() || 'general';
      if (skillsCategoryFilter !== 'all' && skCat !== skillsCategoryFilter) return false;
      if (!q) return true;
      const catMeta = getSkillCategoryMeta(skCat);
      return (
        String(sk.name || '').toLowerCase().includes(q) ||
        String(sk.command || '').toLowerCase().includes(q) ||
        String(sk.description || '').toLowerCase().includes(q) ||
        String(sk.instruction || '').toLowerCase().includes(q) ||
        skCat.toLowerCase().includes(q) ||
        String(catMeta.label || '').toLowerCase().includes(q)
      );
    });

    const cardsHtml = filtered.length
      ? filtered
          .map((sk) => {
            const catMeta = getSkillCategoryMeta(sk.category);
            const isAllRoles = Array.isArray(sk.roleIds) && sk.roleIds.includes('*');
            const boundRoles = isAllRoles
              ? roles
              : roles.filter((r) => Array.isArray(sk.roleIds) && sk.roleIds.includes(r.id));
            const preview = sk.description || sk.instruction || '暂未填写说明或指令正文';
            const isAskingDel = skillConfirmDeleteId === sk.id;

            let rolesClusterHtml = `<span class="ac-skill-unbound-hint">暂未装配</span>`;
            if (isAllRoles) {
              rolesClusterHtml = `<span class="ac-pill indigo" style="font-size:10.5px;">✦ 全部角色</span>`;
            } else if (boundRoles.length) {
              const titleNames = boundRoles.map((r) => r.name).join('、');
              rolesClusterHtml = `
                <div class="ac-skill-role-avatars" title="已装配：${esc(titleNames)}">
                  ${boundRoles
                    .slice(0, 4)
                    .map((r) => `<span class="ac-skill-av-wrap">${renderRoleAvatar(r, 'xs')}</span>`)
                    .join('')}
                  ${boundRoles.length > 4 ? `<span class="ac-skill-av-more mono">+${boundRoles.length - 4}</span>` : ''}
                  <span class="ac-skill-av-count">${boundRoles.length} 角色</span>
                </div>
              `;
            }

            return `
              <article class="ac-skill-card ${sk.enabled === false ? 'is-disabled' : ''}" data-sk-card-open="${esc(sk.id)}">
                <div class="ac-skill-card-head">
                  <div class="ac-skill-card-head-left">
                    <span class="ac-sk-cat-tag is-${esc(catMeta.tone)}">${esc(catMeta.label)}</span>
                    <h4 class="ac-skill-card-title" title="${esc(sk.name)}">${esc(sk.name)}</h4>
                  </div>
                  <div class="ac-skill-card-head-right">
                    ${sk.command ? `<span class="ac-skill-cmd-pill mono">${esc(sk.command)}</span>` : ''}
                    <span class="ac-role-status-dot ${sk.enabled !== false ? 'on' : 'off'}" title="${sk.enabled !== false ? '已启用' : '已停用'}"></span>
                  </div>
                </div>

                <div class="ac-skill-card-desc">${esc(preview)}</div>

                <div class="ac-skill-card-foot">
                  <div class="ac-skill-card-roles">${rolesClusterHtml}</div>
                  <div class="ac-skill-card-actions">
                    ${
                      isAskingDel
                        ? `<span class="ac-gw-del-confirm">
                            <button type="button" class="ac-btn danger sm" data-sk-del-confirm="${esc(sk.id)}">确认删</button>
                            <button type="button" class="ac-btn subtle sm" data-sk-del-cancel="1">取消</button>
                          </span>`
                        : `
                          <button type="button" class="ac-btn subtle sm" data-sk-card-roles="${esc(sk.id)}">装配角色</button>
                          <button type="button" class="ac-btn subtle sm" data-sk-card-edit="${esc(sk.id)}">编辑</button>
                          <button type="button" class="ac-btn danger-subtle sm" data-sk-del-ask="${esc(sk.id)}" title="删除 Skill">${AC_ICONS.trash}</button>
                        `
                    }
                  </div>
                </div>
              </article>
            `;
          })
          .join('')
      : `
        <div class="ac-pane ac-sk-empty-cta" style="grid-column:1/-1;padding:38px 20px;">
          <div class="ac-sk-empty-ico">${AC_ICONS.zap}</div>
          <div style="font-size:14px;font-weight:700;color:var(--text-primary);">${q || skillsCategoryFilter !== 'all' ? '当前筛选下暂无匹配 Skill' : 'Skill 池为空'}</div>
          <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">按分类沉淀团队工作规范与 /快捷指令，角色可直接从池中选择装配</div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center;">
            <button type="button" class="ac-btn primary sm" data-sk-empty-new="1">${AC_ICONS.plus}<span>新建 Skill</span></button>
            <button type="button" class="ac-btn subtle sm" data-sk-empty-import="1">${AC_ICONS.fileText}<span>导入 SKILL.md</span></button>
          </div>
        </div>
      `;

    return `
      <div class="ac-sk-pool">
        <div class="ac-pane ac-sk-pool-toolbar">
          <div class="ac-sk-pool-top">
            <div class="ac-sk-search-wrap">
              <input
                type="text"
                class="ac-input ac-sk-search-input"
                id="acSkillSearchInput"
                name="homenet_skill_filter_q"
                autocomplete="off"
                value="${esc(skillsSearchQuery)}"
                placeholder="搜索 Skill 名称、/快捷指令、分类或说明…"
                aria-label="搜索 Skill"
              />
            </div>
            <div class="ac-sk-pool-top-actions">
              <button type="button" class="ac-btn primary sm" id="acBtnNewSkill">${AC_ICONS.plus}<span>新建 Skill</span></button>
              <button type="button" class="ac-btn subtle sm" id="acBtnImportSkillMd">${AC_ICONS.fileText}<span>导入 SKILL.md</span></button>
            </div>
          </div>

          <div class="ac-sk-cat-bar" role="tablist" aria-label="Skill 分类筛选">
            <button
              type="button"
              class="ac-sk-cat-pill ${skillsCategoryFilter === 'all' ? 'active' : ''}"
              data-sk-cat-filter="all"
            >
              <span>全部</span>
              <span class="mono">${skillsList.length}</span>
            </button>
            ${categories
              .map(
                (c) => `
              <button
                type="button"
                class="ac-sk-cat-pill is-${esc(c.tone)} ${skillsCategoryFilter === c.id ? 'active' : ''}"
                data-sk-cat-filter="${esc(c.id)}"
              >
                <span>${esc(c.label)}</span>
                <span class="mono">${c.count}</span>
              </button>
            `
              )
              .join('')}
          </div>
        </div>

        <div class="ac-skill-card-grid">
          ${cardsHtml}
        </div>
      </div>
    `;
  }

  function renderEngineConfigView() {
    const isDshLive = connection?.mode === 'live' && connection?.connected;
    const isGwReady = Boolean(aiEngineStatus?.gatewayReady || config?.hasModelGatewayKey);
    const contSec = Number(config?.continuousWindowSec || 180);
    const idleMin = Number(config?.idleSplitMinutes || 30);
    const budgetTok = Number(config?.contextBudgetTokens || 12000);
    const egmOn = config?.autoEgmReview === true;
    const fallbackModelShort = shortModelName(config?.defaultAcpModel || 'antigravity/gemini-4-neon');

    const dshStatusBadge = isDshLive
      ? `<span class="ac-pill ok">在线 · ${connection.latencyMs ?? 0}ms</span>`
      : config?.hasToken
        ? `<span class="ac-pill danger">连接异常</span>`
        : `<span class="ac-pill warn">未配置 / 演示</span>`;

    const gwStatusBadge = gatewayProbe
      ? gatewayProbe.ok
        ? `<span class="ac-pill ok">在线 · ${gatewayProbe.latencyMs}ms</span>`
        : `<span class="ac-pill danger">连接异常</span>`
      : isGwReady
        ? `<span class="ac-pill ok">已就绪</span>`
        : `<span class="ac-pill warn">待配置密钥</span>`;

    const contOptions = [
      { value: 60, label: '1 分钟' },
      { value: 180, label: '3 分钟（默认）' },
      { value: 300, label: '5 分钟' },
      { value: 600, label: '10 分钟' },
    ];
    const idleOptions = [
      { value: 15, label: '15 分钟' },
      { value: 30, label: '30 分钟（默认）' },
      { value: 60, label: '1 小时' },
      { value: 120, label: '2 小时' },
    ];
    const budgetOptions = [
      { value: 6000, label: '精简 · 6k', desc: '约 7 千字，省额快答' },
      { value: 12000, label: '均衡 · 12k（默认）', desc: '约 1.5 万字，日常推荐' },
      { value: 24000, label: '长记忆 · 24k', desc: '约 3 万字，长文与代码' },
    ];
    const nearestBudget = budgetOptions.reduce((best, opt) =>
      Math.abs(opt.value - budgetTok) < Math.abs(best.value - budgetTok) ? opt : best
    ).value;

    const dshUrlVal = config?.dshUrl || 'https://192.168.31.12:4414';
    const gwUrlVal = config?.modelGatewayUrl || 'https://192.168.31.12:4400';

    return `
      <div class="ac-engine-page" id="acEngineConfigPage">
        <!-- 1. Status Overview Cards (Clean, plain-language role split) -->
        <div class="ac-engine-grid">
          <div class="ac-pane ac-engine-card ac-engine-status-card">
            <div class="ac-engine-card-head">
              <div class="ac-engine-card-title ac-title-with-ico">${AC_ICONS.globe}<span>极速对话通道</span><span class="ac-engine-role-tag">模型网关</span></div>
              ${gwStatusBadge}
            </div>
            <p class="ac-engine-plain-desc">负责日常问答、代码与网页生成、流式秒回（聚合 Codex / Claude / Gemini 热启动 / DeepSeek 兜底）。</p>
            <div class="ac-engine-meta-kv">
              <span><strong>地址</strong><code class="mono">${esc(gwUrlVal)}</code></span>
              <span><strong>密钥</strong><code class="mono">${config?.hasModelGatewayKey ? esc(config.modelGatewayKeyMask || '已保存') : '未配置'}</code></span>
            </div>
            <div class="ac-engine-card-foot">
              <button type="button" class="ac-btn subtle sm" data-open-engine-conn="gateway">修改连接</button>
              <button type="button" class="ac-btn subtle sm" id="acBtnTestGateway" ${gatewayProbing ? 'disabled' : ''}>
                ${gatewayProbing ? '探测中…' : `${AC_ICONS.zap}<span>测试连通</span>`}
              </button>
            </div>
          </div>

          <div class="ac-pane ac-engine-card ac-engine-status-card">
            <div class="ac-engine-card-head">
              <div class="ac-engine-card-title ac-title-with-ico">${AC_ICONS.server}<span>工具与协作引擎</span><span class="ac-engine-role-tag">12 号主机 DSH</span></div>
              ${dshStatusBadge}
            </div>
            <p class="ac-engine-plain-desc">负责飞牛 NAS、主机运维、MCP 工具调用、多角色频道协作与 OpenCode 免费模型池。</p>
            <div class="ac-engine-meta-kv">
              <span><strong>地址</strong><code class="mono">${esc(dshUrlVal)}</code></span>
              <span><strong>令牌</strong><code class="mono">${config?.hasToken ? esc(config.tokenMask || '已保存') : '未配置'}</code></span>
            </div>
            <div class="ac-engine-card-foot">
              <button type="button" class="ac-btn subtle sm" data-open-engine-conn="dsh">修改连接</button>
              <button type="button" class="ac-btn subtle sm" id="acBtnTestConn">${AC_ICONS.zap}<span>测试连通</span></button>
            </div>
          </div>
        </div>

        <!-- 2. Redirect Banner to Model Management (Replaces redundant default-model text input) -->
        <div class="ac-engine-model-banner">
          <div class="ac-engine-model-banner-txt">
            <span class="ac-pill indigo">✦ 统一收口</span>
            <span>自动路由策略、模型开关与兜底模型（当前：<strong class="mono">${esc(fallbackModelShort)}</strong>）已集中到「模型管理」维护。</span>
          </div>
          <button type="button" class="ac-btn subtle sm" id="acBtnGoModels">前往模型管理 ↗</button>
        </div>

        <!-- 3. Plain-Language Conversation & Memory Preferences -->
        <div class="ac-pane ac-engine-pref-card">
          <div class="ac-engine-card-head">
            <div class="ac-engine-card-title ac-title-with-ico">${AC_ICONS.sliders}<span>对话体验与记忆偏好</span></div>
            <span class="ac-engine-pref-hint">无需理解技术参数，按使用习惯选择即可</span>
          </div>

          <div class="ac-engine-pref-list">
            <div class="ac-engine-pref-row">
              <div class="ac-engine-pref-info">
                <div class="ac-engine-pref-name">频道追问免 @ 时长</div>
                <div class="ac-engine-pref-desc">群聊频道里，在此时间内继续说话会自动发给上一位回复的角色，不用重复 @。</div>
              </div>
              <div class="ac-engine-pref-ctrl">
                <input type="hidden" id="acCfgContSec" value="${esc(String(contSec))}" />
                <div class="ac-pref-pills" role="group" aria-label="频道追问免 @ 时长">
                  ${contOptions
                    .map(
                      (o) =>
                        `<button type="button" class="ac-pref-pill ${contSec === o.value ? 'active' : ''}" data-pref-cont="${o.value}">${esc(o.label)}</button>`
                    )
                    .join('')}
                </div>
              </div>
            </div>

            <div class="ac-engine-pref-row">
              <div class="ac-engine-pref-info">
                <div class="ac-engine-pref-name">超时自动开新话题</div>
                <div class="ac-engine-pref-desc">仅对群聊频道生效；超过设定时间没有发言，系统自动插入一条话题分割线（「主助理 · 小黑」已采用 Dot 连续模式，改由主动助理按天自动折叠超期消息）。</div>
              </div>
              <div class="ac-engine-pref-ctrl">
                <input type="hidden" id="acCfgIdleMin" value="${esc(String(idleMin))}" />
                <div class="ac-pref-pills" role="group" aria-label="超时自动开新话题">
                  ${idleOptions
                    .map(
                      (o) =>
                        `<button type="button" class="ac-pref-pill ${idleMin === o.value ? 'active' : ''}" data-pref-idle="${o.value}">${esc(o.label)}</button>`
                    )
                    .join('')}
                </div>
              </div>
            </div>

            <div class="ac-engine-pref-row is-budget">
              <div class="ac-engine-pref-info">
                <div class="ac-engine-pref-name">单次对话记忆长度</div>
                <div class="ac-engine-pref-desc">每次发给 AI 的历史对话上限，超出后会自动压缩较早的聊天内容。</div>
              </div>
              <div class="ac-engine-pref-ctrl">
                <input type="hidden" id="acCfgBudget" value="${esc(String(budgetTok))}" />
                <div class="ac-pref-tier-grid" role="group" aria-label="单次对话记忆长度">
                  ${budgetOptions
                    .map(
                      (o) => `
                        <button type="button" class="ac-pref-tier-btn ${nearestBudget === o.value ? 'active' : ''}" data-pref-budget="${o.value}">
                          <span class="ac-pref-tier-lbl">${esc(o.label)}</span>
                          <span class="ac-pref-tier-sub">${esc(o.desc)}</span>
                        </button>
                      `
                    )
                    .join('')}
                </div>
              </div>
            </div>

            <div class="ac-engine-pref-row is-toggle">
              <div class="ac-engine-pref-info">
                <div class="ac-engine-pref-name">多角色复杂任务自动复核</div>
                <div class="ac-engine-pref-desc">开启后，多角色协作频道处理复杂任务时会自动请评审角色把关一轮；平时关闭响应更快、更省额度。</div>
              </div>
              <div class="ac-engine-pref-ctrl">
                <label class="ac-switch ac-engine-switch">
                  <input type="checkbox" id="acCfgEgm" ${egmOn ? 'checked' : ''} />
                  <span class="ac-switch-slider"></span>
                  <span class="ac-engine-switch-lbl">${egmOn ? '已开启' : '已关闭（推荐）'}</span>
                </label>
              </div>
            </div>
          </div>
        </div>

        <!-- 4. Collapsible Low-Level Connection & Credentials Drawer (Collapsed by default!) -->
        <details class="ac-advanced-fold" id="acEngineConnFold" ${engineConnEditOpen ? 'open' : ''}>
          <summary class="ac-advanced-fold-sum">
            <span class="ac-title-with-ico">${AC_ICONS.lock || AC_ICONS.server}<span>修改底层连接地址与密钥</span></span>
            <span class="ac-advanced-fold-meta">首次配通后一般无需修改 · 展开可更新地址、Token 或证书选项</span>
          </summary>
          <div class="ac-advanced-fold-body">
            <div class="ac-engine-grid ac-engine-edit-grid">
              <div class="ac-engine-edit-col">
                <div class="ac-engine-edit-col-title">极速对话通道（模型网关 LiteLLM）</div>
                <div class="ac-engine-fields">
                  <div>
                    <label class="ac-field-label" for="acCfgGatewayUrl">模型网关地址</label>
                    <input
                      type="text"
                      class="ac-input mono"
                      id="acCfgGatewayUrl"
                      name="homenet_cfg_gateway_endpoint"
                      autocomplete="off"
                      spellcheck="false"
                      data-lpignore="true"
                      data-1p-ignore="true"
                      value="${esc(gwUrlVal)}"
                      placeholder="https://192.168.31.12:4400"
                    />
                  </div>
                  <div>
                    <div class="ac-field-label ac-field-label-split">
                      <label for="acCfgGatewayKey" style="cursor:pointer;">网关密钥（${config?.hasModelGatewayKey ? `已保存 ${esc(config.modelGatewayKeyMask || '****')}` : '未配置'}）</label>
                      ${
                        config?.hasModelGatewayKey
                          ? `<label class="ac-inline-danger-chk"><input type="checkbox" id="acCfgClearGatewayKey" /><span>清除密钥</span></label>`
                          : ''
                      }
                    </div>
                    ${renderSecretInputHtml({
                      id: 'acCfgGatewayKey',
                      name: 'homenet_cfg_gateway_cred',
                      placeholder: config?.hasModelGatewayKey ? '留空保持不变，输入新值即覆盖' : '粘贴 LiteLLM Master Key (sk-...)',
                    })}
                  </div>
                </div>
              </div>

              <div class="ac-engine-edit-col">
                <div class="ac-engine-edit-col-title">工具与协作引擎（12 号主机 DSH）</div>
                <div class="ac-engine-fields">
                  <div>
                    <label class="ac-field-label" for="acCfgUrl">DSH Workbench 地址</label>
                    <input
                      type="text"
                      class="ac-input mono"
                      id="acCfgUrl"
                      name="homenet_dsh_endpoint_addr"
                      autocomplete="off"
                      spellcheck="false"
                      data-lpignore="true"
                      data-1p-ignore="true"
                      value="${esc(dshUrlVal)}"
                      placeholder="https://192.168.31.12:4414"
                    />
                  </div>
                  <div>
                    <div class="ac-field-label ac-field-label-split">
                      <label for="acCfgToken" style="cursor:pointer;">Bearer Token（${config?.hasToken ? `已保存 ${esc(config.tokenMask || '****')}` : '未配置'}）</label>
                      ${
                        config?.hasToken
                          ? `<label class="ac-inline-danger-chk"><input type="checkbox" id="acCfgClearToken" /><span>清除 Token</span></label>`
                          : ''
                      }
                    </div>
                    ${renderSecretInputHtml({
                      id: 'acCfgToken',
                      name: 'homenet_dsh_bearer_cred',
                      placeholder: config?.hasToken ? '留空保持不变，输入新值即覆盖' : '粘贴 12 号机 tokens.json 中的 Bearer Token',
                    })}
                  </div>
                  <div class="ac-engine-edit-extra">
                    <label class="ac-inline-chk">
                      <input type="checkbox" id="acCfgTls" ${config?.tlsInsecure !== false ? 'checked' : ''} />
                      <span>信任局域网自签名证书</span>
                    </label>
                    <div class="ac-engine-exec-inline">
                      <label class="ac-field-label" for="acCfgExecMode" style="margin:0;">执行模式</label>
                      <select class="ac-input" id="acCfgExecMode" style="max-width:260px;">
                        <option value="dsh_role" ${config?.executionMode !== 'dsh_acp' ? 'selected' : ''}>标准模式（推荐 · 支持工具/飞牛/协作）</option>
                        <option value="dsh_acp" ${config?.executionMode === 'dsh_acp' ? 'selected' : ''}>纯对话兼容模式（不含 MCP 工具）</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </details>

        <!-- Unified Bottom Save Bar -->
        <div class="ac-engine-savebar" style="justify-content:flex-end;">
          <button type="button" class="ac-btn primary" id="acBtnSaveConfig">保存配置</button>
        </div>
      </div>
    `;
  }

  function renderAiSettingsView() {
    const isDshLive = connection?.mode === 'live' && connection?.connected;
    const isGwDirect =
      !isDshLive && (aiEngineStatus?.mode === 'model_gateway' || Boolean(aiEngineStatus?.gatewayReady || config?.hasModelGatewayKey));
    const engineDotCls = isDshLive ? 'ok' : isGwDirect ? 'blue' : 'warn';
    const engineDotTip = isDshLive
      ? `DSH 12 在线 (${connection.latencyMs ?? 0}ms)`
      : isGwDirect
        ? '模型网关直连就绪'
        : '待配置或演示模式';
    const mcpTabCount = Array.isArray(mcpData?.mcpServers)
      ? mcpData.mcpServers.length
      : Number(mcpData?.stats?.tokensEnabled ?? (mcpData?.tokens || []).filter((t) => t.enabled).length);

    return `
      <div class="ac-settings-hub">
        <div class="ac-head-bar ac-settings-subbar">
          <div class="ac-head-left">
            <div class="ac-seg" role="tablist" aria-label="角色与技能管理分页">
              <button type="button" class="ac-seg-btn ${settingsTab === 'roles' ? 'active' : ''}" data-settings-tab="roles">
                ${AC_ICONS.bot}
                <span>角色管理</span>
                <span class="ac-tab-count mono">${roles.length}</span>
              </button>
              <button type="button" class="ac-seg-btn ${settingsTab === 'skills' ? 'active' : ''}" data-settings-tab="skills">
                ${AC_ICONS.zap}
                <span>Skill 管理中心</span>
                <span class="ac-tab-count mono">${skillsList.length}</span>
              </button>
              <button type="button" class="ac-seg-btn ${settingsTab === 'engine' ? 'active' : ''}" data-settings-tab="engine" title="${esc(engineDotTip)}">
                <span class="ac-tab-dot ${engineDotCls}" aria-hidden="true"></span>
                ${AC_ICONS.cpu}
                <span>AI 引擎接入</span>
              </button>
              <button type="button" class="ac-seg-btn ${settingsTab === 'mcp' ? 'active' : ''}" data-settings-tab="mcp">
                ${AC_ICONS.wrench}
                <span>MCP 工具授权</span>
                <span class="ac-tab-count mono">${mcpTabCount}</span>
              </button>
              <button type="button" class="ac-seg-btn ${settingsTab === 'proactive' ? 'active' : ''}" data-settings-tab="proactive">
                ${AC_ICONS.sparkles}
                <span>主动中枢</span>
              </button>
            </div>
          </div>
        </div>

        <div class="ac-tab-panel-anim">
          ${settingsTab === 'roles' ? renderRolesMasterDetail() : ''}
          ${settingsTab === 'skills' ? renderSkillsMasterDetail() : ''}
          ${settingsTab === 'engine' ? renderEngineConfigView() : ''}
          ${settingsTab === 'mcp' ? renderMcpView() : ''}
          ${settingsTab === 'proactive' ? '<div id="acProactiveSettingsHost"></div>' : ''}
        </div>
      </div>
    `;
  }

  function formatHumanRoomName(roomId) {
    if (!roomId || roomId === ASSISTANT_ROOM_ID) return '主助理 · 小黑';
    const found = rooms.find((rm) => rm.id === roomId);
    if (found?.name) return found.name;
    return '默认频道';
  }

  function formatEffortLabel(eff) {
    const e = String(eff || '').toLowerCase();
    if (e === 'low') return '轻量';
    if (e === 'high') return '深度';
    if (e === 'xhigh') return '全量';
    return '标准';
  }

  function formatTargetTypeLabel(tt) {
    const t = String(tt || '').toLowerCase();
    if (t === 'room_message') return '发入频道';
    if (t === 'dsh_acp') return 'DSH 直连';
    if (t === 'dsh_role') return '单角色后台';
    if (t === 'dsh_team') return '团队协同';
    return '自动投递';
  }

  function openScheduleFormModal() {
    const isDshLive = Boolean(connection?.mode === 'live' && connection?.connected);

    const getSchedRolesForSelectedRoom = (roomId) => {
      if (schedFormDraft.targetType !== 'room_message') {
        return roles;
      }
      const targetRm = rooms.find((rm) => rm.id === roomId) || rooms[0] || null;
      if (!targetRm) return roles;
      if (isAssistantRoom(targetRm) || targetRm.id === ASSISTANT_ROOM_ID) {
        const chiefList = roles.filter((r) => r.id === 'chief');
        return chiefList.length ? chiefList : roles.filter((r) => r.isSteward).slice(0, 1);
      }
      if (isDmRoom(targetRm)) {
        const dmRid =
          targetRm.dmRoleId ||
          targetRm.targetRoleId ||
          targetRm.defaultRoleId ||
          (Array.isArray(targetRm.members) && targetRm.members.length === 1 ? targetRm.members[0] : '') ||
          (String(targetRm.id || '').startsWith('room-dm-') ? String(targetRm.id).slice('room-dm-'.length) : '');
        return dmRid ? roles.filter((r) => r.id === dmRid) : [];
      }
      const memberIds = Array.isArray(targetRm.memberRoleIds)
        ? targetRm.memberRoleIds
        : Array.isArray(targetRm.members)
          ? targetRm.members
          : null;
      if (memberIds === null) return roles;
      const memberSet = new Set(memberIds.filter(Boolean));
      return roles.filter((r) => memberSet.has(r.id));
    };

    const formatSchedRoomLabel = (rm) => {
      if (!rm) return '';
      if (isAssistantRoom(rm) || rm.id === ASSISTANT_ROOM_ID) return '主助理 · 小黑';
      if (isDmRoom(rm)) return `💬 ${String(rm.name || '').replace(/^💬\s*/, '')}`;
      return `# ${rm.name}`;
    };

    const buildFormHtml = () => {
      const curEng = schedFormDraft.engine === 'dsh' ? 'dsh' : 'local';
      const curType =
        curEng === 'dsh'
          ? ['daily', 'weekdays', 'weekly', 'once'].includes(schedFormDraft.freq)
            ? schedFormDraft.freq
            : 'daily'
          : ['cron', 'interval', 'daily', 'weekdays', 'weekly', 'once'].includes(schedFormDraft.scheduleType)
            ? schedFormDraft.scheduleType
            : 'daily';
      const showTimeField = ['daily', 'weekdays', 'weekly', 'once'].includes(curType);
      const showWeekdayField = curType === 'weekly';
      const showDateField = curType === 'once';
      const showCronField = curEng === 'local' && curType === 'cron';
      const showIntervalField = curEng === 'local' && curType === 'interval';
      const selectedSchedRoomId = schedFormDraft.roomId || activeRoomId || rooms[0]?.id || '';
      const schedRoleOptions = getSchedRolesForSelectedRoom(selectedSchedRoomId);
      if (
        curEng === 'local' &&
        (schedFormDraft.targetType === 'room_message' || schedFormDraft.targetType === 'dsh_role') &&
        schedRoleOptions.length > 0 &&
        !schedRoleOptions.some((r) => r.id === schedFormDraft.roleId)
      ) {
        schedFormDraft.roleId = schedRoleOptions[0].id;
      }

      return `
        <form id="acSchedForm" class="ac-sched-modal-form" autocomplete="off">
          <div class="ac-tpl-bar">
            <span style="font-size:11px;font-weight:650;color:var(--text-muted);">快捷模板：</span>
            ${SCHED_TEMPLATES.map(
              (tpl) => `
              <button type="button" class="ac-tpl-chip" data-sched-tpl="${esc(tpl.id)}">
                ${tpl.engine === 'dsh' ? AC_ICONS.bot : AC_ICONS.home}
                <span>${esc(tpl.label)}</span>
              </button>
            `
            ).join('')}
          </div>

          <div class="ac-re-row-2">
            <button type="button" class="ac-engine-opt ${curEng === 'local' ? 'active' : ''}" data-sched-engine="local">
              <div class="ac-engine-opt-title">
                <span class="ac-title-with-ico">${AC_ICONS.home}<span>本地增强调度</span></span>
                <span class="ac-pill teal">推荐</span>
              </div>
              <div class="ac-engine-opt-desc">支持东八区 Cron / 间隔巡检，到期自动发入频道唤醒角色</div>
            </button>
            <button type="button" class="ac-engine-opt ${curEng === 'dsh' ? 'active' : ''}" data-sched-engine="dsh">
              <div class="ac-engine-opt-title">
                <span class="ac-title-with-ico">${AC_ICONS.bot}<span>12 机 DSH 计划</span></span>
                <span class="ac-pill indigo">双向同步</span>
              </div>
              <div class="ac-engine-opt-desc">写入 12 号机 DSH 原生计划池，支持定时巡检与汇总报告</div>
            </button>
          </div>

          ${
            curEng === 'dsh' && !isDshLive
              ? `<div class="ac-sched-notice"><span>尚未连通 12 号机 DSH，可切回「本地增强调度」立即运行。</span><button type="button" class="ac-btn subtle sm" data-go-studio="1">配置 DSH ↗</button></div>`
              : ''
          }

          <div class="ac-form-grid">
            <div>
              <label class="ac-field-label" for="acSchedName">任务名称 *</label>
              <input class="ac-input" id="acSchedName" maxlength="${curEng === 'dsh' ? 48 : 80}" required placeholder="例如：每日晨间全网安全与证书巡检" value="${esc(schedFormDraft.name)}" />
            </div>
            <div>
              <label class="ac-field-label" for="acSchedType">执行频率</label>
              <select class="ac-input" id="acSchedType" data-native-select="true">
                ${
                  curEng === 'local'
                    ? `
                  <option value="cron" ${curType === 'cron' ? 'selected' : ''}>5 段 Cron 表达式</option>
                  <option value="interval" ${curType === 'interval' ? 'selected' : ''}>固定分钟间隔</option>
                `
                    : ''
                }
                <option value="daily" ${curType === 'daily' ? 'selected' : ''}>每日定时</option>
                <option value="weekdays" ${curType === 'weekdays' ? 'selected' : ''}>工作日（周一至周五）</option>
                <option value="weekly" ${curType === 'weekly' ? 'selected' : ''}>每周指定星期</option>
                <option value="once" ${curType === 'once' ? 'selected' : ''}>单次指定日期</option>
              </select>
            </div>
            ${
              showCronField
                ? `<div><label class="ac-field-label" for="acSchedCron">Cron 表达式（东八区）</label><input class="ac-input mono" id="acSchedCron" placeholder="*/30 * * * *" value="${esc(schedFormDraft.cronExpr)}" /></div>`
                : ''
            }
            ${
              showIntervalField
                ? `<div><label class="ac-field-label" for="acSchedInterval">间隔分钟数</label><input class="ac-input mono" id="acSchedInterval" type="number" min="1" max="10080" value="${esc(String(schedFormDraft.intervalMinutes || '30'))}" /></div>`
                : ''
            }
            ${
              showTimeField
                ? `<div><label class="ac-field-label" for="acSchedTime">执行时刻（东八区）</label><input class="ac-input mono" id="acSchedTime" type="time" value="${esc(schedFormDraft.time || '09:00')}" /></div>`
                : ''
            }
            ${
              showWeekdayField
                ? `<div><label class="ac-field-label" for="acSchedWeekday">星期几</label><select class="ac-input" id="acSchedWeekday" data-native-select="true">${WEEKDAY_LABELS.map((lbl, idx) => `<option value="${idx}" ${Number(schedFormDraft.weekday ?? 1) === idx ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}</select></div>`
                : ''
            }
            ${
              showDateField
                ? `<div><label class="ac-field-label" for="acSchedDate">指定日期（东八区）</label><input class="ac-input mono" id="acSchedDate" type="date" value="${esc(schedFormDraft.date || tomorrowShanghaiYmd())}" /></div>`
                : ''
            }
            ${
              curEng === 'local'
                ? `
              <div>
                <label class="ac-field-label" for="acSchedTargetType">投递目标</label>
                <select class="ac-input" id="acSchedTargetType" data-native-select="true">
                  <option value="room_message" ${schedFormDraft.targetType === 'room_message' ? 'selected' : ''}>发入频道并唤醒角色</option>
                  <option value="dsh_acp" ${schedFormDraft.targetType === 'dsh_acp' ? 'selected' : ''}>DSH 直连后台执行</option>
                  <option value="dsh_role" ${schedFormDraft.targetType === 'dsh_role' ? 'selected' : ''}>单角色后台任务</option>
                  <option value="dsh_team" ${schedFormDraft.targetType === 'dsh_team' ? 'selected' : ''}>团队协同拆解复核</option>
                </select>
              </div>
              ${
                schedFormDraft.targetType === 'room_message'
                  ? `<div><label class="ac-field-label" for="acSchedRoomId">目标频道</label><select class="ac-input" id="acSchedRoomId" data-native-select="true">${rooms
                      .map((rm) => `<option value="${esc(rm.id)}" ${selectedSchedRoomId === rm.id ? 'selected' : ''}>${esc(formatSchedRoomLabel(rm))}</option>`)
                      .join('')}</select></div>`
                  : ''
              }
              ${
                schedFormDraft.targetType === 'room_message' || schedFormDraft.targetType === 'dsh_role'
                  ? `<div><label class="ac-field-label" for="acSchedRoleId">承接角色</label><select class="ac-input" id="acSchedRoleId" data-native-select="true">${schedRoleOptions
                      .map((r) => `<option value="${esc(r.id)}" ${schedFormDraft.roleId === r.id ? 'selected' : ''}>${esc(r.name)}</option>`)
                      .join('')}</select></div>`
                  : ''
              }
            `
                : `
              <div>
                <label class="ac-field-label" for="acSchedKind">计划类型</label>
                <select class="ac-input" id="acSchedKind" data-native-select="true">
                  <option value="custom" ${schedFormDraft.kind === 'custom' ? 'selected' : ''}>自定义提示词任务</option>
                  <option value="tasks" ${schedFormDraft.kind === 'tasks' ? 'selected' : ''}>12 机任务汇总报告</option>
                  <option value="nodes" ${schedFormDraft.kind === 'nodes' ? 'selected' : ''}>12 机节点健康报告</option>
                </select>
              </div>
            `
            }
            <div>
              <label class="ac-field-label" for="acSchedModel">指定模型（留空跟随角色）</label>
              <input class="ac-input mono" id="acSchedModel" list="acSchedModelList" placeholder="留空跟随角色默认模型" value="${esc(schedFormDraft.model)}" />
              <datalist id="acSchedModelList">${dedupeBaseModels(models.filter((m) => m.available !== false)).map((m) => `<option value="${esc(m.id)}"></option>`).join('')}</datalist>
            </div>
            <div>
              <label class="ac-field-label" for="acSchedEffort">思考深度</label>
              <select class="ac-input" id="acSchedEffort" data-native-select="true">
                <option value="low" ${schedFormDraft.effort === 'low' ? 'selected' : ''}>轻量 · 快速巡检</option>
                <option value="medium" ${(schedFormDraft.effort || 'medium') === 'medium' ? 'selected' : ''}>标准 · 均衡推理</option>
                <option value="high" ${schedFormDraft.effort === 'high' ? 'selected' : ''}>深度 · 排障与周报</option>
                <option value="xhigh" ${schedFormDraft.effort === 'xhigh' ? 'selected' : ''}>全量 · 复杂推演</option>
              </select>
            </div>
          </div>

          <div>
            <label class="ac-field-label" for="acSchedGoal">任务说明与执行指令 *</label>
            <textarea class="ac-input" id="acSchedGoal" rows="3" style="height:auto;padding:8px 10px;" required placeholder="描述到期触发时希望角色自动执行的巡检、汇总或任务步骤…">${esc(schedFormDraft.goal)}</textarea>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding-top:4px;">
            <label class="ac-inline-chk">
              <input type="checkbox" id="acSchedEnabled" ${schedFormDraft.enabled !== false ? 'checked' : ''} />
              <span>保存后立即启用</span>
            </label>
            <div style="display:flex;gap:8px;">
              <button type="button" class="ac-btn subtle sm" id="acBtnSchedModalCancel">取消</button>
              <button type="submit" class="ac-btn primary sm" ${schedFormBusy ? 'disabled' : ''}>${schedFormBusy ? '保存中…' : schedFormMode === 'edit' ? '保存修改' : '创建定时任务'}</button>
            </div>
          </div>
        </form>
      `;
    };

    openModal({
      title: schedFormMode === 'edit' ? '编辑定时任务' : '新建定时任务',
      width: 660,
      contentHtml: `<div id="acSchedModalInner">${buildFormHtml()}</div>`,
      onMount(modalEl, { close }) {
        const bindModalForm = () => {
          const inner = modalEl.querySelector('#acSchedModalInner');
          if (!inner) return;
          const redraw = () => {
            inner.innerHTML = buildFormHtml();
            bindModalForm();
          };
          inner.querySelector('#acBtnSchedModalCancel')?.addEventListener('click', () => {
            resetSchedForm();
            close();
          });
          inner.querySelectorAll('[data-go-studio]').forEach((b) => {
            b.addEventListener('click', () => {
              close();
              ctx?.navigate?.('agent-settings', { section: 'dsh' });
            });
          });
          inner.querySelectorAll('[data-sched-tpl]').forEach((b) => {
            b.addEventListener('click', () => {
              syncSchedDraftFromDom(inner);
              const tpl = SCHED_TEMPLATES.find((t) => t.id === b.getAttribute('data-sched-tpl'));
              if (!tpl) return;
              schedFormDraft = {
                ...schedFormDraft,
                engine: tpl.engine,
                name: tpl.name,
                goal: tpl.goal,
                scheduleType: tpl.scheduleType || schedFormDraft.scheduleType || 'daily',
                freq: tpl.freq || tpl.scheduleType || 'daily',
                kind: tpl.kind || 'custom',
                cronExpr: tpl.cronExpr || schedFormDraft.cronExpr || '*/30 * * * *',
                time: tpl.time || schedFormDraft.time || '09:00',
                weekday: tpl.weekday !== undefined ? String(tpl.weekday) : schedFormDraft.weekday,
                targetType: tpl.targetType || schedFormDraft.targetType || 'room_message',
                roleId: tpl.roleId || schedFormDraft.roleId || 'chief',
                effort: tpl.effort || 'medium',
              };
              redraw();
            });
          });
          inner.querySelectorAll('[data-sched-engine]').forEach((b) => {
            b.addEventListener('click', () => {
              if (b.disabled) return;
              syncSchedDraftFromDom(inner);
              const nextEng = b.getAttribute('data-sched-engine') === 'dsh' ? 'dsh' : 'local';
              schedFormDraft.engine = nextEng;
              if (nextEng === 'dsh' && !['daily', 'weekdays', 'weekly', 'once'].includes(schedFormDraft.freq)) {
                schedFormDraft.freq = 'daily';
              }
              redraw();
            });
          });
          const formEl = inner.querySelector('#acSchedForm');
          if (formEl) {
            formEl.querySelector('#acSchedType')?.addEventListener('change', (e) => {
              syncSchedDraftFromDom(inner);
              if (schedFormDraft.engine === 'dsh') schedFormDraft.freq = e.target.value;
              else schedFormDraft.scheduleType = e.target.value;
              redraw();
            });
            formEl.querySelector('#acSchedTargetType')?.addEventListener('change', (e) => {
              syncSchedDraftFromDom(inner);
              schedFormDraft.targetType = e.target.value;
              redraw();
            });
            formEl.querySelector('#acSchedRoomId')?.addEventListener('change', (e) => {
              syncSchedDraftFromDom(inner);
              schedFormDraft.roomId = e.target.value;
              redraw();
            });
            formEl.querySelector('#acSchedKind')?.addEventListener('change', (e) => {
              syncSchedDraftFromDom(inner);
              schedFormDraft.kind = e.target.value;
              redraw();
            });
            formEl.addEventListener('submit', (e) => {
              e.preventDefault();
              syncSchedDraftFromDom(inner);
              handleSubmitScheduleForm();
            });
          }
        };
        bindModalForm();
      },
    });
  }

  function renderSchedulesView() {
    const items = Array.isArray(schedulesData?.items) ? schedulesData.items : [];
    const summary = schedulesData?.summary || {
      total: items.length,
      enabledCount: items.filter((x) => x.enabled).length,
      dshCount: items.filter((x) => x.engine === 'dsh').length,
      localCount: items.filter((x) => x.engine !== 'dsh').length,
    };
    const dshSynced = Boolean(schedulesData?.dshSynced);
    const dshError = String(schedulesData?.dshError || '');

    const filteredItems = items.filter((it) => {
      if (schedEngineFilter === 'local') return it.engine !== 'dsh';
      if (schedEngineFilter === 'dsh') return it.engine === 'dsh';
      return true;
    });

    const activeRatePct =
      summary.total > 0 ? Math.round((summary.enabledCount / summary.total) * 100) : 0;
    const ringR = 20;
    const ringC = 2 * Math.PI * ringR;
    const ringOff = ringC * (1 - activeRatePct / 100);

    const rMap = roleMap();

    return `
      <div class="ac-schedules ac-sched-single-vp">
        <!-- Top 4 Compact KPI Cards -->
        <div class="ac-kpi-grid">
          <div class="ac-kpi-card">
            <div class="ac-kpi-top-row">
              <div class="ac-kpi-title-group">
                <span class="ac-kpi-icon tok">${renderKpiIconSvg('sched_total')}</span>
                <span class="ac-kpi-label">总定时计划</span>
              </div>
              <span class="ac-pill indigo mono">UTC+8</span>
            </div>
            <div class="ac-kpi-val ac-tnum">${esc(String(summary.total ?? 0))}</div>
            <div class="ac-kpi-sub">
              <span>本地增强 ${esc(String(summary.localCount ?? 0))}</span>
              <span>DSH 计划 ${esc(String(summary.dshCount ?? 0))}</span>
            </div>
          </div>

          <div class="ac-kpi-card">
            <div class="ac-kpi-top-row">
              <div class="ac-kpi-title-group">
                <span class="ac-kpi-icon req">${renderKpiIconSvg('sched_active')}</span>
                <span class="ac-kpi-label">启用中计划</span>
              </div>
              <span class="ac-pill ${summary.enabledCount > 0 ? 'ok' : ''}">${summary.total > 0 ? `${activeRatePct}% 活跃` : '待创建'}</span>
            </div>
            <div class="ac-kpi-ring-row">
              <div>
                <div class="ac-kpi-val ac-tnum">${esc(String(summary.enabledCount ?? 0))}</div>
                <div class="ac-kpi-sub" style="margin-top:4px;">暂停/已完成 ${esc(String(Math.max(0, (summary.total || 0) - (summary.enabledCount || 0))))}</div>
              </div>
              <svg class="ac-kpi-ring" viewBox="0 0 48 48" aria-hidden="true">
                <circle class="ac-kpi-ring-track" cx="24" cy="24" r="${ringR}"></circle>
                ${
                  activeRatePct > 0
                    ? `<circle class="ac-kpi-ring-fill" cx="24" cy="24" r="${ringR}" stroke-dasharray="${ringC.toFixed(1)}" stroke-dashoffset="${ringOff.toFixed(1)}"></circle>`
                    : ''
                }
              </svg>
            </div>
          </div>

          <div class="ac-kpi-card">
            <div class="ac-kpi-top-row">
              <div class="ac-kpi-title-group">
                <span class="ac-kpi-icon cat">${renderKpiIconSvg('sched_dsh')}</span>
                <span class="ac-kpi-label">DSH 底座同步</span>
              </div>
              <span class="ac-pill ${dshSynced ? 'ok' : 'warn'}">${dshSynced ? '在线同步' : '本地自治'}</span>
            </div>
            <div class="ac-kpi-val ac-title-with-ico" style="font-size:17px;padding-top:4px;">
              <span class="ac-tab-dot ${dshSynced ? 'ok' : 'warn'}"></span>
              <span>${dshSynced ? '双向同步中' : '本地独立运行'}</span>
            </div>
            <div class="ac-kpi-sub" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(dshError || '12 号机 DSH 定时计划同步')}">
              <span>${esc(dshSynced ? `已同步 ${summary.dshCount || 0} 条远端计划` : '本地引擎准点调度')}</span>
            </div>
          </div>

          <div class="ac-kpi-card">
            <div class="ac-kpi-top-row">
              <div class="ac-kpi-title-group">
                <span class="ac-kpi-icon cache">${renderKpiIconSvg('sched_local')}</span>
                <span class="ac-kpi-label">本地入房增强</span>
              </div>
              <span class="ac-pill teal">Cron · 入房</span>
            </div>
            <div class="ac-kpi-val ac-tnum">${esc(String(summary.localCount ?? 0))}</div>
            <div class="ac-kpi-sub">
              <span>支持 Cron 与自动入频道唤醒</span>
            </div>
          </div>
        </div>

        <!-- Top Filter & Action Toolbar -->
        <div class="ac-usage-toolbar">
          <div class="ac-usage-toolbar-left">
            <div class="ac-seg" role="tablist" aria-label="调度引擎筛选">
              <button type="button" class="ac-seg-btn ${schedEngineFilter === 'all' ? 'active' : ''}" data-sched-filter="all">全部 (${esc(String(summary.total ?? 0))})</button>
              <button type="button" class="ac-seg-btn ${schedEngineFilter === 'local' ? 'active' : ''}" data-sched-filter="local">${AC_ICONS.home}<span>本地增强 (${esc(String(summary.localCount ?? 0))})</span></button>
              <button type="button" class="ac-seg-btn ${schedEngineFilter === 'dsh' ? 'active' : ''}" data-sched-filter="dsh">${AC_ICONS.bot}<span>DSH 同步 (${esc(String(summary.dshCount ?? 0))})</span></button>
            </div>
          </div>
          <div class="ac-usage-toolbar-right">
            <button type="button" class="ac-btn subtle sm" id="acBtnSchedRefresh" ${schedulesLoading ? 'disabled' : ''}>
              <span class="${schedulesLoading ? 'ac-spin' : ''}" style="display:inline-flex;">${AC_ICONS.refresh}</span>
              <span>${schedulesLoading ? '同步中…' : '刷新计划'}</span>
            </button>
            <button type="button" class="ac-btn primary sm" id="acBtnSchedToggleForm">
              ${AC_ICONS.plus}<span>新建定时任务</span>
            </button>
          </div>
        </div>

        ${
          schedulesError
            ? `
          <div class="ac-pane" style="padding:12px 16px;border-color:var(--danger-border);flex-direction:row;align-items:center;justify-content:space-between;gap:12px;">
            <span class="ac-title-with-ico" style="color:var(--danger-text);font-size:12.5px;font-weight:600;">${AC_ICONS.alert}<span>${esc(schedulesError)}</span></span>
            <button type="button" class="ac-btn primary sm" id="acBtnSchedRetry">重试加载</button>
          </div>
        `
            : ''
        }

        <!-- Scrollable Schedules List -->
        <div class="ac-usage-card ac-sched-list-card">
          <div class="ac-usage-card-head">
            <div class="ac-usage-card-title ac-title-with-ico">
              ${AC_ICONS.clock}
              <span>自动化计划列表</span>
              <span class="ac-pill">${esc(String(filteredItems.length))} 项</span>
            </div>
          </div>

          <div class="ac-sched-list-scroll">
          ${
            schedulesLoading && !schedulesData
              ? `<div style="padding:28px;text-align:center;color:var(--text-muted);font-size:12.5px;">正在加载定时计划…</div>`
              : filteredItems.length === 0
                ? `
                <div class="ac-empty-healthy" style="padding:28px 16px;">
                  <div style="opacity:0.65;">${AC_ICONS.clock}</div>
                  <div style="font-size:13.5px;font-weight:700;color:var(--text-primary);">暂无定时任务</div>
                  <button type="button" class="ac-btn primary sm" id="acBtnSchedEmptyNew" style="margin-top:8px;">${AC_ICONS.plus}<span>新建定时任务</span></button>
                </div>
              `
                : `
                <div class="ac-sched-list">
                  ${filteredItems
                    .map((it) => {
                      const itemKey = `${it.engine}:${it.id}`;
                      const isExpanded = schedExpandedRunsKey === itemKey;
                      const isRunningNow = schedRunningKey === itemKey;
                      const isAskingDel = schedConfirmDeleteKey === itemKey;
                      const roleObj = it.roleId ? rMap.get(it.roleId) : null;
                      const targetDesc =
                        it.engine === 'dsh'
                          ? `DSH 计划${it.model ? ` · ${shortModelName(it.model)}` : ''}`
                          : it.targetType === 'room_message'
                            ? `${formatHumanRoomName(it.roomId)} → @${roleObj?.name || '群管家'}`
                            : `${formatTargetTypeLabel(it.targetType)}${roleObj?.name ? ` · @${roleObj.name}` : ''}`;

                      const statusCls = it.finished
                        ? ''
                        : it.enabled
                          ? 'ok'
                          : 'warn';
                      const statusText = it.finished
                        ? '已完成'
                        : it.enabled
                          ? '启用中'
                          : '已暂停';

                      const runsState = schedRunsByKey.get(itemKey);

                      return `
                        <div class="ac-sched-item ${!it.enabled ? 'is-disabled' : ''} ${isExpanded ? 'is-expanded' : ''}">
                          <div class="ac-sched-main">
                            <div class="ac-sched-info">
                              <div class="ac-sched-title-row">
                                <span class="ac-pill ${it.engine === 'dsh' ? 'indigo' : 'teal'} ac-title-with-ico">${it.engine === 'dsh' ? AC_ICONS.bot : AC_ICONS.home}<span>${it.engine === 'dsh' ? 'DSH 同步' : '本地增强'}</span></span>
                                <span class="ac-sched-name">${esc(it.name || '未命名计划')}</span>
                                <span class="ac-pill blue mono">${esc(describeScheduleFreq(it))}</span>
                                <span class="ac-pill ${statusCls}">${esc(statusText)}</span>
                                ${
                                  it.lastStatus
                                    ? `<span class="ac-pill ${it.lastStatus === 'completed' || it.lastStatus === 'ok' ? 'ok' : it.lastStatus === 'failed' ? 'danger' : 'indigo'}">上次: ${esc(it.lastStatus === 'completed' || it.lastStatus === 'ok' ? '成功' : it.lastStatus === 'failed' ? '失败' : it.lastStatus)}</span>`
                                    : ''
                                }
                              </div>
                              <div class="ac-sched-goal">${esc(it.goal || '')}</div>
                              <div class="ac-sched-meta-row">
                                <span>投递：${esc(targetDesc)}</span>
                                ${it.model ? `<span class="ac-msg-model">${esc(shortModelName(it.model))}</span>` : ''}
                                ${it.effort ? `<span class="ac-pill">深度：${esc(formatEffortLabel(it.effort))}</span>` : ''}
                                <span>下次：<strong class="mono" style="color:var(--text-primary);">${esc(it.enabled ? fmtCountdown(it.nextRunAt || it.nextRunIso) : '已暂停')}</strong>${it.nextRunAt || it.nextRunIso ? ` <span class="mono">(${esc(fmtShanghaiDateTime(it.nextRunAt || it.nextRunIso))})</span>` : ''}</span>
                                ${it.lastRunAt || it.lastRunIso ? `<span>最近：<span class="mono">${esc(fmtShanghaiDateTime(it.lastRunAt || it.lastRunIso))}</span></span>` : ''}
                              </div>
                            </div>

                            <div class="ac-sched-actions">
                              <button type="button" class="ac-btn primary sm" data-sched-run="${esc(it.id)}" data-sched-engine="${esc(it.engine)}" ${isRunningNow ? 'disabled' : ''}>
                                ${isRunningNow ? '执行中…' : `${AC_ICONS.play}<span>立即执行</span>`}
                              </button>
                              <button type="button" class="ac-btn subtle sm" data-sched-toggle="${esc(it.id)}" data-sched-engine="${esc(it.engine)}" data-sched-next-enabled="${it.enabled ? '0' : '1'}">
                                ${it.enabled ? `${AC_ICONS.pause}<span>暂停</span>` : `${AC_ICONS.play}<span>启用</span>`}
                              </button>
                              <button type="button" class="ac-btn ${isExpanded ? 'primary' : 'subtle'} sm" data-sched-runs="${esc(it.id)}" data-sched-engine="${esc(it.engine)}">
                                ${AC_ICONS.history}<span>历史</span>
                              </button>
                              <button type="button" class="ac-btn subtle sm" data-sched-edit="${esc(it.id)}" data-sched-engine="${esc(it.engine)}">
                                编辑
                              </button>
                              ${
                                isAskingDel
                                  ? `
                                <span class="ac-gw-del-confirm">
                                  <button type="button" class="ac-btn danger sm" data-sched-del-confirm="${esc(it.id)}" data-sched-engine="${esc(it.engine)}">确认删除</button>
                                  <button type="button" class="ac-btn subtle sm" data-sched-del-cancel="1">取消</button>
                                </span>
                              `
                                  : `<button type="button" class="ac-btn danger-subtle sm" data-sched-del-ask="${esc(itemKey)}">删除</button>`
                              }
                            </div>
                          </div>

                          ${
                            isExpanded
                              ? `
                            <div class="ac-sched-runs-drawer">
                              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                                <strong style="font-size:12px;color:var(--text-primary);">📜 最近执行历史与输出报告（${esc(it.name)}）</strong>
                                <button type="button" class="ac-btn subtle sm" data-sched-runs-refresh="${esc(it.id)}" data-sched-engine="${esc(it.engine)}">↻ 刷新记录</button>
                              </div>
                              ${
                                runsState?.loading
                                  ? `<div style="font-size:12px;color:var(--text-muted);padding:8px 0;">正在加载执行记录…</div>`
                                  : runsState?.error
                                    ? `<div style="font-size:12px;color:var(--danger-text);padding:6px 0;">⚠️ ${esc(runsState.error)}</div>`
                                    : !runsState?.items?.length
                                      ? `<div style="font-size:12px;color:var(--text-muted);padding:8px 0;">暂无历史执行记录，可点击上方「▶ 立即执行」测试首跑。</div>`
                                      : runsState.items
                                          .map((run) => {
                                            const rEng = run.engine || it.engine;
                                            const rStatus = String(run.status || run.runStatus || 'completed').toLowerCase();
                                            const rTone =
                                              rStatus === 'completed' || rStatus === 'ok' || rStatus === 'succeeded'
                                                ? 'ok'
                                                : rStatus === 'running' || rStatus === 'queued'
                                                  ? 'blue'
                                                  : 'danger';
                                            const detKey = `${rEng}:${run.id}`;
                                            const isDetOpen = schedOpenRunDetailKey === detKey;
                                            const detState = schedRunDetailByKey.get(detKey);
                                            const detObj = detState?.detail || null;
                                            const excerpt =
                                              run.error ||
                                              run.failure ||
                                              run.summary ||
                                              run.answer ||
                                              run.title ||
                                              '执行完成';

                                            return `
                                              <div class="ac-sched-run-row">
                                                <div class="ac-sched-run-head">
                                                  <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                                                    <span class="ac-pill ${rTone}">${esc(rStatus)}</span>
                                                    <span class="mono" style="font-size:11.5px;font-weight:650;">${esc(fmtShanghaiDateTime(run.startedAt || run.at))}</span>
                                                    ${run.durationMs != null ? `<span class="mono" style="font-size:11px;color:var(--text-muted);">耗时 ${esc(fmtElapsed(run.durationMs) || `${run.durationMs}ms`)}</span>` : ''}
                                                    ${run.actualModel || run.model ? `<span class="ac-msg-model">${esc(shortModelName(run.actualModel || run.model))}</span>` : ''}
                                                  </div>
                                                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                                    ${
                                                      run.roomId
                                                        ? `<button type="button" class="ac-btn subtle sm" data-sched-jump-room="${esc(run.roomId)}" data-sched-jump-msg="${esc(run.messageId || '')}">${AC_ICONS.messageSquare}<span>定位消息 ↗</span></button>`
                                                        : ''
                                                    }
                                                    <button type="button" class="ac-btn subtle sm" data-sched-run-detail="${esc(run.id)}" data-sched-engine="${esc(rEng)}">
                                                      ${isDetOpen ? '收起报告 ▲' : '查看详情 ▼'}
                                                    </button>
                                                  </div>
                                                </div>
                                                <div style="font-size:11.5px;color:${run.error || run.failure ? 'var(--danger-text)' : 'var(--text-secondary)'};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                                                  ${esc(excerpt)}
                                                </div>
                                                ${
                                                  isDetOpen
                                                    ? `
                                                  <div class="ac-sched-run-detail mono">
                                                    ${
                                                      detState?.loading
                                                        ? '正在读取完整执行报告…'
                                                        : detState?.error
                                                          ? `读取失败：${esc(detState.error)}`
                                                          : esc(
                                                              detObj?.answer ||
                                                                detObj?.summary ||
                                                                detObj?.output ||
                                                                detObj?.error ||
                                                                detObj?.failure ||
                                                                JSON.stringify(detObj || run, null, 2)
                                                            )
                                                    }
                                                  </div>
                                                `
                                                    : ''
                                                }
                                              </div>
                                            `;
                                          })
                                          .join('')
                              }
                            </div>
                          `
                              : ''
                          }
                        </div>
                      `;
                    })
                    .join('')}
                </div>
              `
          }
          </div>
        </div>
      </div>
    `;
  }

  function openMcpToolsModal() {
    const toolsCatalog = Array.isArray(mcpData?.toolsCatalog) ? mcpData.toolsCatalog : [];
    const recentCalls = Array.isArray(mcpData?.recentCalls) ? mcpData.recentCalls : [];
    let activeToolName = mcpSelectedToolName || toolsCatalog[0]?.name || '';
    let searchQ = '';

    const buildBody = () => {
      const q = searchQ.trim().toLowerCase();
      const filtered = toolsCatalog.filter(
        (t) => !q || `${t.name} ${t.description || ''} ${t.domain || ''}`.toLowerCase().includes(q)
      );
      const sel = toolsCatalog.find((t) => t.name === activeToolName) || filtered[0] || null;
      return `
        <div class="ac-mcp-modal-grid">
          <div class="ac-mcp-modal-col">
            <input class="ac-input" id="acMcpModalSearch" placeholder="搜索 42 项工具…" value="${esc(searchQ)}" style="height:30px;font-size:12px;" />
            <div class="ac-mcp-modal-list">
              ${filtered
                .map(
                  (t) => `
                <button type="button" class="ac-role-list-item ${sel?.name === t.name ? 'active' : ''}" data-mcp-modal-pick="${esc(t.name)}">
                  <div class="ac-role-list-main">
                    <div class="ac-role-list-top"><span class="mono" style="font-size:12px;font-weight:680;">${esc(t.name)}</span></div>
                    <div style="font-size:11px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(t.description || '')}</div>
                  </div>
                  <span class="ac-pill ${MCP_SCOPE_META[t.scope]?.tone || 'blue'} mono">${esc(t.scope)}</span>
                </button>
              `
                )
                .join('')}
            </div>
          </div>
          <div class="ac-mcp-modal-col">
            ${
              sel
                ? `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                <code class="mono" style="font-size:12.5px;font-weight:700;color:var(--accent-text);">${esc(sel.name)}</code>
                <span class="ac-pill">${esc(MCP_DOMAIN_LABELS[sel.domain] || sel.domain)}</span>
              </div>
              <div style="font-size:11.5px;color:var(--text-secondary);">${esc(sel.description || '')}</div>
              <label class="ac-field-label" for="acMcpModalArgs">调用参数 JSON</label>
              <textarea class="ac-mcp-args-editor" id="acMcpModalArgs" style="min-height:92px;" spellcheck="false">${esc(mcpTestArgsText || buildSampleMcpArgs(sel))}</textarea>
              <div style="display:flex;justify-content:flex-end;gap:8px;">
                <button type="button" class="ac-btn primary sm" id="acMcpModalRun" ${mcpTestingTool ? 'disabled' : ''}>${AC_ICONS.play}<span>${mcpTestingTool ? '执行中…' : '在线试跑'}</span></button>
              </div>
              ${
                mcpTestResult
                  ? `<pre class="ac-mcp-test-output" style="max-height:150px;">${esc(JSON.stringify(mcpTestResult.result ?? mcpTestResult, null, 2))}</pre>`
                  : ''
              }
            `
                : `<div style="font-size:12px;color:var(--text-muted);">暂无可用工具</div>`
            }
            <div style="margin-top:auto;padding-top:8px;border-top:1px solid var(--ios-divider);font-size:11px;color:var(--text-muted);">
              近期审计记录：${recentCalls.length} 条
            </div>
          </div>
        </div>
      `;
    };

    openModal({
      title: `MCP 工具目录与在线调试 (${toolsCatalog.length || 42})`,
      width: 820,
      contentHtml: `<div id="acMcpModalHost">${buildBody()}</div>`,
      onMount(modalEl) {
        const bind = () => {
          const box = modalEl.querySelector('#acMcpModalHost');
          if (!box) return;
          const redraw = () => {
            box.innerHTML = buildBody();
            bind();
          };
          box.querySelector('#acMcpModalSearch')?.addEventListener('input', (e) => {
            searchQ = e.target.value;
            redraw();
            const inp = box.querySelector('#acMcpModalSearch');
            if (inp) {
              inp.focus();
              inp.setSelectionRange(searchQ.length, searchQ.length);
            }
          });
          box.querySelectorAll('[data-mcp-modal-pick]').forEach((b) => {
            b.addEventListener('click', () => {
              activeToolName = b.getAttribute('data-mcp-modal-pick') || '';
              mcpSelectedToolName = activeToolName;
              const t = toolsCatalog.find((x) => x.name === activeToolName);
              if (t) mcpTestArgsText = buildSampleMcpArgs(t);
              redraw();
            });
          });
          box.querySelector('#acMcpModalRun')?.addEventListener('click', async () => {
            mcpSelectedToolName = activeToolName;
            mcpTestArgsText = box.querySelector('#acMcpModalArgs')?.value || '{}';
            await handleRunMcpTestTool();
            redraw();
          });
        };
        bind();
      },
    });
  }

  function buildStandardMcpJsonConfig(mcpUrl, rawToken = '') {
    const tokenVal = rawToken || '<YOUR_MCP_TOKEN>';
    const guides = mcpData?.connectionGuides;
    if (guides && typeof guides.standardConfig === 'string' && guides.standardConfig.trim()) {
      return guides.standardConfig.split('<YOUR_MCP_TOKEN>').join(tokenVal);
    }
    if (guides && typeof guides.streamableHttpSnippet === 'string' && guides.streamableHttpSnippet.trim()) {
      return guides.streamableHttpSnippet.split('<YOUR_MCP_TOKEN>').join(tokenVal);
    }
    return JSON.stringify(
      {
        mcpServers: {
          homenet: {
            type: 'http',
            url: mcpUrl,
            headers: {
              Authorization: `Bearer ${tokenVal}`,
            },
          },
        },
      },
      null,
      2
    );
  }

  function openMcpConnectDrawer() {
    const scopesOrder = ['read', 'write', 'high_risk', 'personal_notes', 'personal_ledger'];

    const buildDrawerHtml = () => {
      const tokens = Array.isArray(mcpData?.tokens) ? mcpData.tokens : [];
      const connGuides = mcpData?.connectionGuides || {};
      const mcpEndpoint =
        String(connGuides.mcpEndpoint || '').trim() || `${window.location.origin}/api/mcp`;
      const standardJson = buildStandardMcpJsonConfig(mcpEndpoint, lastCreatedRawToken);

      return `
        <div class="ac-mcp-drawer">
          <section class="ac-mcp-drw-sec">
            <div class="ac-mcp-drw-sec-head">
              <strong class="ac-title-with-ico">${AC_ICONS.globe}<span>标准 Streamable HTTP 端点</span></strong>
              <span class="ac-pill blue">通用 MCP 协议</span>
            </div>
            <div class="ac-mcp-endpoint-bar">
              <code class="mono ac-mcp-endpoint-url" title="${esc(mcpEndpoint)}">${esc(mcpEndpoint)}</code>
              <button type="button" class="ac-btn subtle sm" data-drw-copy="${esc(mcpEndpoint)}" data-drw-copy-msg="已复制 MCP 端点 URL">${AC_ICONS.copy}<span>复制 URL</span></button>
            </div>
            <div class="ac-mcp-code-wrap">
              <div class="ac-mcp-code-head">
                <span>通用标准 JSON 配置（不区分客户端）</span>
                <button type="button" class="ac-btn primary sm" data-drw-copy="${esc(standardJson)}" data-drw-copy-msg="已复制标准 MCP JSON 配置">${AC_ICONS.copy}<span>复制 JSON</span></button>
              </div>
              <pre class="ac-mcp-code-pre">${esc(standardJson)}</pre>
            </div>
            <div style="font-size:11px;color:var(--text-muted);line-height:1.5;">
              支持所有兼容 MCP Streamable HTTP 协议的 AI 客户端与代理服务；下方签发令牌后将自动代入 JSON 预览，方便一键复制。
            </div>
          </section>

          <section class="ac-mcp-drw-sec">
            <div class="ac-mcp-drw-sec-head">
              <strong class="ac-title-with-ico">${AC_ICONS.key}<span>访问令牌管理 (${tokens.length})</span></strong>
              <span class="ac-pill mono">SHA-256</span>
            </div>

            ${
              lastCreatedRawToken
                ? `
              <div class="ac-mcp-secret-banner">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                  <strong class="ac-title-with-ico" style="font-size:12px;">${AC_ICONS.key}<span>「${esc(lastCreatedTokenName)}」仅显示一次</span></strong>
                  <button type="button" class="ac-btn subtle sm" id="acBtnDismissRawToken">收起</button>
                </div>
                <div class="ac-mcp-secret-box">
                  <code class="ac-mcp-secret-val">${esc(lastCreatedRawToken)}</code>
                  <button type="button" class="ac-btn primary sm" data-drw-copy="${esc(lastCreatedRawToken)}" data-drw-copy-msg="已复制 MCP 明文密钥">${AC_ICONS.copy}<span>复制</span></button>
                </div>
              </div>
            `
                : ''
            }

            <form id="acMcpCreateTokenForm" class="ac-mcp-quick-form" autocomplete="off">
              <div class="ac-mcp-quick-row">
                <input class="ac-input" id="acMcpTokenName" maxlength="64" placeholder="令牌名称（如：常规运维巡检）" value="${esc(mcpTokenName)}" />
                <button type="submit" class="ac-btn primary sm" ${mcpCreatingToken ? 'disabled' : ''}>${AC_ICONS.plus}<span>${mcpCreatingToken ? '签发中…' : '签发令牌'}</span></button>
              </div>
              <div class="ac-mcp-preset-row">
                <button type="button" class="ac-tpl-chip" data-mcp-name-preset="只读巡检令牌" data-mcp-preset-scopes="read">只读巡检</button>
                <button type="button" class="ac-tpl-chip" data-mcp-name-preset="常规运维令牌" data-mcp-preset-scopes="read,write">读写运维</button>
                <button type="button" class="ac-tpl-chip" data-mcp-name-preset="全栈含随手记令牌" data-mcp-preset-scopes="read,write,personal_notes">运维 + 随手记</button>
              </div>
              <div class="ac-mcp-scope-pills">
                ${scopesOrder
                  .map((sc) => {
                    const meta = MCP_SCOPE_META[sc];
                    const active = mcpTokenScopes.has(sc);
                    return `<button type="button" class="ac-mcp-scope-chip ${active ? `on ${meta.tone}` : ''}" data-mcp-new-scope="${esc(sc)}" title="${esc(meta.desc)}">${active ? '✓ ' : '+ '}${esc(meta.title.replace(/^[^\s]+\s*/, '') || sc)}</button>`;
                  })
                  .join('')}
              </div>
            </form>

            <div class="ac-mcp-drw-tokens">
              ${
                tokens.length === 0
                  ? `<div class="ac-roles-list-empty">尚未签发外部 MCP 访问令牌</div>`
                  : tokens
                      .map((tok) => {
                        const tokScopes = new Set(Array.isArray(tok.scopes) ? tok.scopes : []);
                        const isAskingRevoke = mcpConfirmDeleteTokenId === tok.id;
                        return `
                          <div class="ac-mcp-token-row ${!tok.enabled ? 'is-disabled' : ''}">
                            <div style="display:flex;flex-direction:column;gap:5px;min-width:0;flex:1;">
                              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                <strong style="font-size:12.5px;">${esc(tok.name)}</strong>
                                <code class="ac-inline-code">${esc(tok.tokenPrefix || 'hm_mcp_****')}…</code>
                                <span class="ac-pill ${tok.enabled ? 'ok' : 'warn'}">${tok.enabled ? '启用' : '停用'}</span>
                                <span class="mono" style="font-size:10.5px;color:var(--text-muted);">${esc(String(tok.callCount ?? 0))} 次</span>
                              </div>
                              <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                                ${scopesOrder
                                  .map((sc) => {
                                    const has = tokScopes.has(sc);
                                    const tone = MCP_SCOPE_META[sc]?.tone || 'blue';
                                    return `<button type="button" class="ac-mcp-scope-chip ${has ? `on ${tone}` : ''}" data-mcp-tok-scope="${esc(tok.id)}" data-scope="${esc(sc)}" title="${esc(MCP_SCOPE_META[sc]?.desc || sc)}">${has ? '✓ ' : '+ '}${esc(sc)}</button>`;
                                  })
                                  .join('')}
                              </div>
                            </div>
                            <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                              <button type="button" class="ac-btn subtle sm" data-mcp-tok-toggle="${esc(tok.id)}" data-next-enabled="${tok.enabled ? '0' : '1'}">${tok.enabled ? AC_ICONS.pause : AC_ICONS.play}<span>${tok.enabled ? '停用' : '启用'}</span></button>
                              ${
                                isAskingRevoke
                                  ? `<span class="ac-gw-del-confirm"><button type="button" class="ac-btn danger sm" data-mcp-tok-del-confirm="${esc(tok.id)}">确认吊销</button><button type="button" class="ac-btn subtle sm" data-mcp-tok-del-cancel="1">取消</button></span>`
                                  : `<button type="button" class="ac-btn danger-subtle sm" data-mcp-tok-del-ask="${esc(tok.id)}">吊销</button>`
                              }
                            </div>
                          </div>
                        `;
                      })
                      .join('')
              }
            </div>
          </section>
        </div>
      `;
    };

    openDrawer({
      title: '通用 MCP 接入与令牌',
      subtitle: '统一标准 Streamable HTTP 接入 · 令牌签发、启停与吊销',
      width: 560,
      contentHtml: `<div id="acMcpDrawerHost">${buildDrawerHtml()}</div>`,
      onMount(drawerBodyEl) {
        const bindDrawer = () => {
          const box = drawerBodyEl.querySelector('#acMcpDrawerHost');
          if (!box || !document.body.contains(box)) {
            activeMcpDrawerRedraw = null;
            return;
          }
          const redraw = () => {
            if (!document.body.contains(box)) {
              activeMcpDrawerRedraw = null;
              return;
            }
            box.innerHTML = buildDrawerHtml();
            bindDrawer();
          };
          activeMcpDrawerRedraw = redraw;

          box.querySelectorAll('[data-drw-copy]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const txt = btn.getAttribute('data-drw-copy') || '';
              const msg = btn.getAttribute('data-drw-copy-msg') || '已复制到剪贴板';
              copyTextSafe(txt, msg);
            });
          });

          box.querySelector('#acBtnDismissRawToken')?.addEventListener('click', () => {
            lastCreatedRawToken = '';
            lastCreatedTokenName = '';
            redraw();
          });

          box.querySelector('#acMcpTokenName')?.addEventListener('input', (e) => {
            mcpTokenName = e.target.value;
          });

          box.querySelectorAll('[data-mcp-name-preset]').forEach((btn) => {
            btn.addEventListener('click', () => {
              mcpTokenName = btn.getAttribute('data-mcp-name-preset') || '';
              const rawSc = btn.getAttribute('data-mcp-preset-scopes') || 'read';
              mcpTokenScopes = new Set(rawSc.split(',').filter(Boolean));
              redraw();
            });
          });

          box.querySelectorAll('[data-mcp-new-scope]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const sc = btn.getAttribute('data-mcp-new-scope');
              if (!sc) return;
              if (mcpTokenScopes.has(sc)) {
                if (mcpTokenScopes.size <= 1) {
                  toast('至少需保留 1 个授权权限域', 'warn');
                  return;
                }
                mcpTokenScopes.delete(sc);
              } else {
                mcpTokenScopes.add(sc);
              }
              redraw();
            });
          });

          box.querySelector('#acMcpCreateTokenForm')?.addEventListener('submit', (e) => {
            e.preventDefault();
            const val = box.querySelector('#acMcpTokenName')?.value ?? mcpTokenName;
            handleCreateMcpToken(val);
          });

          box.querySelectorAll('[data-mcp-tok-scope]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const tokId = btn.getAttribute('data-mcp-tok-scope');
              const sc = btn.getAttribute('data-scope');
              const tok = (mcpData?.tokens || []).find((t) => t.id === tokId);
              if (!tok || !sc) return;
              const set = new Set(Array.isArray(tok.scopes) ? tok.scopes : []);
              if (set.has(sc)) {
                if (set.size <= 1) {
                  toast('每个令牌至少需保留 1 个权限域（如 read）', 'warn');
                  return;
                }
                set.delete(sc);
              } else {
                set.add(sc);
              }
              handleUpdateMcpToken(tokId, { scopes: Array.from(set) }, `已更新令牌「${tok.name}」权限范围`);
            });
          });

          box.querySelectorAll('[data-mcp-tok-toggle]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const tokId = btn.getAttribute('data-mcp-tok-toggle');
              const nextEn = btn.getAttribute('data-next-enabled') === '1';
              handleUpdateMcpToken(tokId, { enabled: nextEn }, nextEn ? '已启用该 MCP 令牌' : '已停用该 MCP 令牌');
            });
          });

          box.querySelectorAll('[data-mcp-tok-del-ask]').forEach((btn) => {
            btn.addEventListener('click', () => {
              mcpConfirmDeleteTokenId = btn.getAttribute('data-mcp-tok-del-ask') || '';
              redraw();
            });
          });

          box.querySelectorAll('[data-mcp-tok-del-cancel]').forEach((btn) => {
            btn.addEventListener('click', () => {
              mcpConfirmDeleteTokenId = '';
              redraw();
            });
          });

          box.querySelectorAll('[data-mcp-tok-del-confirm]').forEach((btn) => {
            btn.addEventListener('click', () => {
              handleDeleteMcpToken(btn.getAttribute('data-mcp-tok-del-confirm'));
            });
          });
        };

        bindDrawer();
      },
    });
  }

  function renderMcpView() {
    const servers = Array.isArray(mcpData?.mcpServers) ? mcpData.mcpServers : [];
    const onlineCount = servers.filter((s) =>
      ['online', 'ready', 'active'].includes(String(s.status || '').toLowerCase())
    ).length;

    const serverCardsHtml =
      mcpLoading && !mcpData
        ? `<div class="ac-pane ac-sk-empty-cta" style="grid-column:1/-1;padding:38px 20px;color:var(--text-muted);font-size:12.5px;">正在加载已安装的 MCP 服务列表…</div>`
        : servers.length === 0
          ? `
            <div class="ac-pane ac-sk-empty-cta" style="grid-column:1/-1;padding:38px 20px;">
              <div class="ac-sk-empty-ico">${AC_ICONS.wrench}</div>
              <div style="font-size:14px;font-weight:700;color:var(--text-primary);">暂未检测到已安装 MCP 服务</div>
              <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">请点击右上「刷新」重新拉取，或通过「通用接入与令牌」配置外部标准 MCP 客户端</div>
              <button type="button" class="ac-btn primary sm" id="acBtnMcpRetryEmpty">${AC_ICONS.refresh}<span>重新加载</span></button>
            </div>
          `
          : servers
              .map((srv) => {
                const st = String(srv.status || '').toLowerCase();
                const statusTone = ['online', 'ready', 'active'].includes(st)
                  ? 'is-online'
                  : ['degraded', 'warn', 'partial'].includes(st)
                    ? 'is-warn'
                    : 'is-offline';
                const statusText =
                  srv.statusLabel ||
                  (statusTone === 'is-online' ? '在线' : statusTone === 'is-warn' ? '部分可用' : '离线');
                const isEditable = srv.editableRoles === true;
                const isSaving = mcpSavingServerId === srv.id;
                const allowedIds = getMcpServerAllowedRoleIds(srv);
                const allowedSet = new Set(allowedIds);

                const toolsChips = Array.isArray(srv.toolsSummary)
                  ? srv.toolsSummary.filter(Boolean)
                  : typeof srv.toolsSummary === 'string' && srv.toolsSummary.trim()
                    ? srv.toolsSummary
                        .split(/[,，\s]+/)
                        .map((x) => x.trim())
                        .filter(Boolean)
                    : [];

                const authorizedRoles = roles.filter((r) => allowedSet.has(r.id));
                const unassignedRoles = roles.filter((r) => !allowedSet.has(r.id));
                const iconMeta = getMcpServerIconMeta(srv);
                const iconSrc = safeUrl(srv.iconUrl || '', { allowRelative: true });

                return `
                  <article class="ac-pane ac-mcp-server-card ${isSaving ? 'is-saving' : ''}">
                    <div class="ac-mcp-server-head">
                      <div class="ac-mcp-server-head-left">
                        <button
                          type="button"
                          class="ac-mcp-server-ico-btn is-tone-${esc(iconMeta.tone)} ${iconSrc ? 'has-custom-img' : ''}"
                          data-mcp-srv-pick-icon="${esc(srv.id)}"
                          title="点击更换 MCP 图标"
                          aria-label="${esc(`更换 ${srv.name || srv.id} 的图标`)}"
                          ${isSaving ? 'disabled' : ''}
                        >
                          <span class="ac-mcp-server-ico-inner">
                            ${
                              iconSrc
                                ? `<img src="${esc(iconSrc)}" alt="" class="ac-mcp-server-ico-img" data-mcp-ico-fallback="${esc(srv.id)}" />`
                                : iconMeta.svg
                            }
                          </span>
                          <span class="ac-mcp-ico-edit-badge" aria-hidden="true">${AC_ICONS.pencil}</span>
                        </button>
                        <div class="ac-mcp-server-titles">
                          <div class="ac-mcp-server-name-row">
                            <h3 class="ac-mcp-server-name">${esc(srv.name || srv.id)}</h3>
                            ${srv.source ? `<span class="ac-mcp-source-tag">${esc(srv.source)}</span>` : ''}
                          </div>
                        </div>
                      </div>
                      <div class="ac-mcp-server-head-right">
                        ${
                          srv.isCustom === true
                            ? `
                          <div class="ac-mcp-custom-acts">
                            <button
                              type="button"
                              class="ac-mcp-card-act-btn"
                              data-mcp-srv-edit="${esc(srv.id)}"
                              title="编辑自定义 MCP"
                              aria-label="编辑"
                              ${isSaving ? 'disabled' : ''}
                            >${AC_ICONS.pencil}</button>
                            <button
                              type="button"
                              class="ac-mcp-card-act-btn is-danger"
                              data-mcp-srv-delete="${esc(srv.id)}"
                              title="删除自定义 MCP"
                              aria-label="删除"
                              ${isSaving ? 'disabled' : ''}
                            >${AC_ICONS.trash}</button>
                          </div>
                        `
                            : ''
                        }
                        <span class="ac-mcp-status-pill ${statusTone}">
                          <span class="ac-mcp-dot ${statusTone}"></span>
                          <span>${esc(statusText)}</span>
                        </span>
                      </div>
                    </div>

                    <div class="ac-mcp-server-body">
                      <p class="ac-mcp-server-desc">${esc(srv.description || '提供标准 MCP 工具调用能力')}</p>
                      ${
                        toolsChips.length
                          ? `
                        <div class="ac-mcp-tools-summary">
                          ${toolsChips
                            .slice(0, 8)
                            .map((t) => `<code class="ac-mcp-tool-pill mono">${esc(t)}</code>`)
                            .join('')}
                          ${toolsChips.length > 8 ? `<span class="ac-mcp-tool-more mono">+${toolsChips.length - 8}</span>` : ''}
                        </div>
                      `
                          : ''
                      }
                    </div>

                    <div class="ac-mcp-roles-box">
                      <div class="ac-mcp-roles-head">
                        <span class="ac-mcp-roles-lbl">
                          <span>授权接入角色</span>
                          <span class="mono ac-mcp-roles-cnt">${authorizedRoles.length}/${roles.length}</span>
                        </span>
                        ${
                          isEditable
                            ? ''
                            : `<span class="ac-mcp-managed-note ac-title-with-ico">${AC_ICONS.lock}<span>由 12 机安全策略托管</span></span>`
                        }
                      </div>

                      <div class="ac-mcp-role-pills">
                        ${
                          isEditable
                            ? `
                              ${
                                authorizedRoles.length
                                  ? authorizedRoles
                                      .map(
                                        (r) => `
                                      <span class="ac-mcp-role-chip is-checked is-removable">
                                        ${renderRoleAvatar(r, 'xs')}
                                        <span>${esc(r.name)}</span>
                                        <button
                                          type="button"
                                          class="ac-mcp-role-rm-btn"
                                          data-mcp-srv-remove-role="${esc(srv.id)}"
                                          data-role-id="${esc(r.id)}"
                                          ${isSaving ? 'disabled' : ''}
                                          title="${esc(`移除「${r.name}」的访问权限`)}"
                                          aria-label="${esc(`移除「${r.name}」`)}"
                                        >×</button>
                                      </span>
                                    `
                                      )
                                      .join('')
                                  : `<span class="ac-mcp-roles-empty">暂未授权角色</span>`
                              }
                              ${
                                unassignedRoles.length > 0
                                  ? `
                                <button
                                  type="button"
                                  class="ac-mcp-add-role-btn"
                                  data-mcp-srv-add-role-trigger="${esc(srv.id)}"
                                  aria-expanded="false"
                                  ${isSaving ? 'disabled' : ''}
                                  title="添加可访问此 MCP 的角色"
                                >
                                  ${AC_ICONS.plus}<span>添加角色</span>
                                </button>
                              `
                                  : ''
                              }
                            `
                            : authorizedRoles.length
                              ? authorizedRoles
                                  .map(
                                    (r) => `
                                  <span class="ac-mcp-role-chip is-readonly is-checked">
                                    ${renderRoleAvatar(r, 'xs')}
                                    <span>${esc(r.name)}</span>
                                  </span>
                                `
                                  )
                                  .join('')
                              : `<span class="ac-mcp-roles-empty">当前策略下暂无已授权角色</span>`
                        }
                      </div>
                    </div>
                  </article>
                `;
              })
              .join('');

    return `
      <div class="ac-mcp ac-mcp-clean-page">
        <div class="ac-mcp-topbar">
          <div class="ac-mcp-topbar-left">
            <h2 class="ac-mcp-topbar-title ac-title-with-ico">
              ${AC_ICONS.wrench}
              <span>已安装 MCP 服务 (${servers.length})</span>
            </h2>
            <span class="ac-pill ${onlineCount > 0 ? 'ok' : ''}">
              <span class="ac-mcp-dot ${onlineCount > 0 ? 'is-online' : 'is-offline'}" style="margin-right:4px;"></span>
              <span>在线 ${onlineCount}</span>
            </span>
          </div>
          <div class="ac-mcp-topbar-actions">
            <button type="button" class="ac-btn subtle sm" id="acBtnMcpRefresh" ${mcpLoading ? 'disabled' : ''}>
              <span class="${mcpLoading ? 'ac-spin' : ''}" style="display:inline-flex;">${AC_ICONS.refresh}</span>
              <span>刷新</span>
            </button>
            <button type="button" class="ac-btn subtle sm" id="acBtnOpenMcpConnectDrawer">
              ${AC_ICONS.key}<span>通用接入与令牌</span>
            </button>
            <button type="button" class="ac-btn subtle sm" id="acBtnOpenMcpToolsModal">
              ${AC_ICONS.zap}<span>工具目录 ↗</span>
            </button>
            <button type="button" class="ac-btn primary sm" id="acBtnAddMcpServer">
              ${AC_ICONS.plus}<span>添加 MCP</span>
            </button>
          </div>
        </div>

        ${
          mcpError
            ? `
          <div class="ac-pane" style="padding:10px 14px;border-color:var(--danger-border);flex-direction:row;align-items:center;justify-content:space-between;gap:10px;">
            <span class="ac-title-with-ico" style="color:var(--danger-text);font-size:12px;font-weight:600;">${AC_ICONS.alert}<span>${esc(mcpError)}</span></span>
            <button type="button" class="ac-btn primary sm" id="acBtnMcpRetry">重试</button>
          </div>
        `
            : ''
        }

        <div class="ac-mcp-server-grid">
          ${serverCardsHtml}
        </div>
      </div>
    `;
  }

  function handleEditUserMessage(msgId) {
    if (!msgId) return;
    const msg = messages.find((item) => item && item.id === msgId);
    if (!msg) return;
    const rawText = String(msg.content || '');
    composerText = rawText;
    composerHtml = esc(rawText).replace(/\r\n?/g, '\n').replace(/\n/g, '<br>');

    const rawAtts = [
      ...(Array.isArray(msg.meta?.attachments) ? msg.meta.attachments : []),
      ...(Array.isArray(msg.attachments) ? msg.attachments : []),
    ];
    const seenAttIds = new Set();
    const restoredImgs = [];
    for (const att of rawAtts) {
      const aid = att?.id || att?.artifactId;
      if (!aid || seenAttIds.has(aid)) continue;
      const isImg = att.category === 'image' || String(att.mimeType || '').startsWith('image/');
      if (!isImg) continue;
      seenAttIds.add(aid);
      restoredImgs.push({
        id: aid,
        title: String(att.title || att.filename || att.label || '图片').replace(/^(?:🖼️|📄|📎)\s*/, ''),
        mimeType: att.mimeType || 'image/png',
        category: 'image',
        previewUrl:
          att.localPreviewUrl ||
          att.previewUrl ||
          `/api/agent-chat/artifacts/${encodeURIComponent(aid)}/content`,
        sizeBytes: att.sizeBytes || 0,
      });
    }
    if (restoredImgs.length > 0) {
      composerAttachments = restoredImgs;
      syncComposerAttachTrayInPlace();
    }

    const comp = hostEl.querySelector('#acComposer');
    if (comp) {
      comp.innerHTML = composerHtml;
      syncRichComposerState(comp);
      comp.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      focusRichComposerEnd(comp);
    } else {
      syncComposerUiInPlace();
    }
    toast('已带入输入框，修改后回车发送', 'info');
  }

  function insertAtText(handle) {
    const matched = findRoleByHandle(handle);
    const mentionableRoles = getMentionableRolesForCurrentRoom();
    if (matched && !mentionableRoles.some((r) => r.id === matched.id)) {
      mentionOpen = false;
      skillMenuOpen = false;
      hostEl.querySelector('#acMentionPop')?.classList.remove('open');
      hostEl.querySelector('#acSkillPop')?.classList.remove('open');
      toast('当前会话仅可 @ 本会话成员', 'info');
      return;
    }
    const chipHtml = matched
      ? `<span class="ac-inline-chip is-mention has-av" contenteditable="false" data-mention-role="${esc(matched.id)}" data-mention-name="${esc(matched.name)}"><span class="ac-mention-av">${renderRoleAvatar(matched, 'xs')}</span><span>@${esc(matched.name)}</span></span>`
      : null;
    mentionOpen = false;
    skillMenuOpen = false;
    hostEl.querySelector('#acMentionPop')?.classList.remove('open');
    hostEl.querySelector('#acSkillPop')?.classList.remove('open');
    const comp = hostEl.querySelector('#acComposer');
    if (comp) {
      if (chipHtml) {
        insertInlineChipAtCaret(comp, chipHtml, null);
      } else {
        insertPlainTextAtCaret(comp, `${handle} `);
      }
    } else if (chipHtml) {
      composerHtml = `${composerHtml}${chipHtml}\u00A0`;
      composerText = `${composerText ? `${composerText} ` : ''}@${matched.name} `;
      render({ preserveFocus: false });
      focusRichComposerEnd(hostEl.querySelector('#acComposer'));
    }
  }

  function applyMentionChoice(handle) {
    const matched = findRoleByHandle(handle);
    const chipHtml = matched
      ? `<span class="ac-inline-chip is-mention has-av" contenteditable="false" data-mention-role="${esc(matched.id)}" data-mention-name="${esc(matched.name)}"><span class="ac-mention-av">${renderRoleAvatar(matched, 'xs')}</span><span>@${esc(matched.name)}</span></span>`
      : null;
    mentionOpen = false;
    skillMenuOpen = false;
    hostEl.querySelector('#acMentionPop')?.classList.remove('open');
    hostEl.querySelector('#acSkillPop')?.classList.remove('open');
    const comp = hostEl.querySelector('#acComposer');
    if (comp) {
      if (chipHtml) {
        insertInlineChipAtCaret(comp, chipHtml, /(^|\s)@[^\s@]*$/);
      } else {
        insertPlainTextAtCaret(comp, `${handle} `);
      }
    }
  }

  function toggleArchivedSegmentInPlace(dividerId) {
    if (!dividerId) return;
    const streamEl = hostEl.querySelector('#acStream');
    const prevBar = streamEl?.querySelector(`.ac-clear-divider-bar[data-msg-id="${CSS.escape(dividerId)}"]`);
    const prevTop = prevBar ? prevBar.getBoundingClientRect().top : null;

    if (expandedSegmentIds.has(dividerId)) expandedSegmentIds.delete(dividerId);
    else expandedSegmentIds.add(dividerId);

    updateChatStageInPlace({ forceStream: true, scrollBottom: false, stickIfNearBottom: false });

    if (streamEl && prevTop !== null) {
      const nextBar = streamEl.querySelector(`.ac-clear-divider-bar[data-msg-id="${CSS.escape(dividerId)}"]`);
      if (nextBar) {
        const delta = nextBar.getBoundingClientRect().top - prevTop;
        streamEl.scrollTop = Math.max(0, streamEl.scrollTop + delta);
      }
    }
  }

  function applySkillChoice(skillId) {
    const builtinCmd = BUILTIN_SLASH_COMMANDS.find((x) => x.id === skillId);
    skillMenuOpen = false;
    mentionOpen = false;
    hostEl.querySelector('#acSkillPop')?.classList.remove('open');
    hostEl.querySelector('#acMentionPop')?.classList.remove('open');
    const comp = hostEl.querySelector('#acComposer');

    if (builtinCmd) {
      const curRaw = comp ? serializeRichComposer(comp).text : composerText;
      const isOnlySlashToken = !curRaw || /^\/[^\s/]*$/.test(curRaw.trim());
      if (builtinCmd.command === '/subagent') {
        if (isOnlySlashToken) {
          clearComposerInPlace();
          openSubagentDispatchModal();
        } else if (comp) {
          comp.textContent = '/subagent ';
          syncRichComposerState(comp);
          focusRichComposerEnd(comp);
        }
        return;
      }
      if (builtinCmd.command === '/btw') {
        if (isOnlySlashToken) {
          clearComposerInPlace();
          openBtwWidget();
        } else if (comp) {
          comp.textContent = '/btw ';
          syncRichComposerState(comp);
          focusRichComposerEnd(comp);
        }
        return;
      }
      clearComposerInPlace();
      executeBuiltinSlashCommand(builtinCmd.command, '');
      return;
    }

    const sk = getCommandSkills().find((x) => x.id === skillId);
    if (!sk) return;
    const chipHtml = `<span class="ac-inline-chip is-skill" contenteditable="false" data-skill-cmd="${esc(sk.command)}" data-skill-id="${esc(sk.id)}">${esc(sk.command)}</span>`;
    if (comp) {
      insertInlineChipAtCaret(comp, chipHtml, /(^|\s)\/[^\s/]*$/);
    }
  }

  function bindSkillPopEvents(scopeEl) {
    if (!scopeEl) return;
    scopeEl.querySelectorAll('[data-pick-skill]').forEach((btn) => {
      btn.addEventListener('click', () => applySkillChoice(btn.getAttribute('data-pick-skill')));
    });
    scopeEl.querySelectorAll('[data-open-custom-skills]').forEach((btn) => {
      btn.addEventListener('click', () => openCustomSkillsModal());
    });
    scopeEl.querySelectorAll('[data-open-skill-center]').forEach((btn) => {
      btn.addEventListener('click', () => {
        skillMenuOpen = false;
        hostEl.querySelector('#acSkillPop')?.classList.remove('open');
        ctx?.navigate?.('agent-settings', { section: 'skills' });
      });
    });
  }

  function bindRightInspectorEvents(scopeEl) {
    if (!scopeEl) return;

    const todoQuickInp = scopeEl.querySelector('#acTodoQuickInput');
    if (todoQuickInp) {
      todoQuickInp.addEventListener('input', (e) => {
        todoQuickDraft = e.target.value;
      });
      todoQuickInp.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229 || isImeComposing) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          handleAddTodo(todoQuickInp.value);
        }
      });
    }

    scopeEl.querySelectorAll('[data-toggle-todo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tid = btn.getAttribute('data-toggle-todo') || '';
        const nextSt = btn.getAttribute('data-next-status') || 'done';
        if (tid) handleToggleTodo(tid, nextSt);
      });
    });

    scopeEl.querySelectorAll('[data-del-todo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tid = btn.getAttribute('data-del-todo') || '';
        if (tid) handleDeleteTodo(tid);
      });
    });

    scopeEl.querySelector('#acBtnOpenArtifactsHub')?.addEventListener('click', () => {
      ctx?.navigate?.('agent-artifacts');
    });

    scopeEl.querySelectorAll('[data-open-art-hub-item]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const artId = btn.getAttribute('data-open-art-hub-item') || '';
        ctx?.navigate?.('agent-artifacts', artId ? { artifactId: artId } : undefined);
      });
    });

    scopeEl.querySelectorAll('[data-jump-art-msg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const msgId = btn.getAttribute('data-jump-art-msg') || '';
        if (msgId) flashMessageInDom(msgId, { useJumpHighlight: true });
      });
    });

    scopeEl.querySelectorAll('[data-chat-lightbox-url]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const url = btn.getAttribute('data-chat-lightbox-url') || '';
        const title = btn.getAttribute('data-chat-lightbox-title') || '图片预览';
        if (url) openChatLightbox(url, title);
      });
    });

    scopeEl.querySelectorAll('[data-cite-artifact-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-cite-artifact-id') || '';
        const label = btn.getAttribute('data-cite-artifact-label') || '📎 附件';
        const category = btn.getAttribute('data-cite-artifact-category') || 'file';
        if (!id) return;
        insertAttachmentChipInComposer({ id, label, category });
        toast(`已引用 ${label}`, 'info');
      });
    });

    scopeEl.querySelectorAll('[data-remove-room-role]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const rid = btn.getAttribute('data-remove-room-role') || '';
        if (rid) handleToggleRoomMember(rid, 'remove');
      });
    });

    scopeEl.querySelectorAll('[data-add-room-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-add-room-role') || '';
        if (rid) handleToggleRoomMember(rid, 'add');
      });
    });

    scopeEl.querySelectorAll('[data-open-role-detail]').forEach((card) => {
      const openDetail = () => {
        const rid = card.getAttribute('data-open-role-detail') || '';
        if (!rid || !getAllowedRightTabsForRoom(activeRoom()).includes('members')) return;
        inspectRoleId = rid;
        rightTab = 'members';
        updateRightInspectorInPlace({ animate: true });
      };
      card.addEventListener('click', openDetail);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openDetail();
        }
      });
    });

    scopeEl.querySelector('#acBtnRightRoleBack')?.addEventListener('click', () => {
      inspectRoleId = '';
      updateRightInspectorInPlace({ animate: true });
    });

    scopeEl.querySelectorAll('[data-goto-role-settings]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-goto-role-settings') || '';
        if (!rid) return;
        ctx?.navigate?.('agent-settings', {
          section: 'roles',
          focusRoleId: rid,
          returnRoomId: activeRoomId || ASSISTANT_ROOM_ID,
        });
      });
    });

    scopeEl.querySelectorAll('[data-open-model-picker]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const rid = btn.getAttribute('data-open-model-picker') || '';
        if (rid) openModelPickerPopover(btn, rid);
      });
    });

    scopeEl.querySelectorAll('[data-insert-at]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        insertAtText(btn.getAttribute('data-insert-at'));
      });
    });

    scopeEl.querySelectorAll('[data-start-dm-role]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const rid = btn.getAttribute('data-start-dm-role') || '';
        if (rid) handleStartDm(rid);
      });
    });

    scopeEl.querySelectorAll('[data-jump-msg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        flashMessageInDom(btn.getAttribute('data-jump-msg'));
      });
    });

    scopeEl.querySelectorAll('[data-ac-copy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.getAttribute('data-ac-copy') || '';
        copyTextSafe(raw);
      });
    });

    scopeEl.querySelector('#acBtnCompactAllCtx')?.addEventListener('click', () => {
      handleCompactContext('');
    });

    scopeEl.querySelectorAll('[data-compact-role-ctx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-compact-role-ctx') || '';
        if (rid) handleCompactContext(rid);
      });
    });

    syncBrainPaneMount(scopeEl);
  }

  function updateRightInspectorInPlace({ animate = true, scrollRoleCtxId = '' } = {}) {
    if (destroyed || pageMode !== 'chat') return false;
    const curRoom = activeRoom();
    const inAsst = getRoomTypeForInspector(curRoom) === 'assistant';
    ensureValidRightTabForRoom(curRoom);
    const rightBody = hostEl.querySelector('.ac-right-body');
    if (!rightBody) {
      render({ preserveFocus: true });
      return false;
    }
    const { rightHtml, todoSummary, deliverableTotal, roomMembersCount } = renderChatWorkspace({ rightOnly: true });

    // Update room-differentiated tab active state & counters in-place (zero shell rebuild!)
    hostEl.querySelectorAll('.ac-right-tabs [data-right-tab]').forEach((tabBtn) => {
      const key = tabBtn.getAttribute('data-right-tab');
      tabBtn.classList.toggle('active', key === rightTab);
      if (key === 'brain') {
        tabBtn.textContent = `关注${brainAttentionCount > 0 ? `(${brainAttentionCount})` : ''}`;
      } else if (key === 'tasks') {
        tabBtn.textContent = `任务${todoSummary.total > 0 ? `(${todoSummary.done}/${todoSummary.total})` : ''}`;
      } else if (key === 'artifacts') {
        tabBtn.textContent = `产物${deliverableTotal > 0 ? `(${deliverableTotal})` : ''}`;
      } else if (key === 'members') {
        tabBtn.textContent = `角色(${roomMembersCount})`;
      } else if (key === 'context') {
        tabBtn.textContent = '上下文';
      }
    });

    // If Brain tab is already mounted in rightBody and animate=false (background poll), keep it undisturbed!
    if (inAsst && rightTab === 'brain' && !animate && rightBody.querySelector('#acBrainPaneHost') && brainPaneHandle) {
      return true;
    }

    // Sync stage header role context chip highlight in-place
    hostEl.querySelectorAll('.ac-stage-ctx-chip[data-inspect-role-ctx]').forEach((chip) => {
      const rid = chip.getAttribute('data-inspect-role-ctx') || '';
      chip.classList.toggle('is-active', rightTab === 'context' && Boolean(rid) && rid === highlightedCtxRoleId);
    });

    rightBody.innerHTML = rightHtml;
    rightBody.scrollTop = 0;
    bindRightInspectorEvents(rightBody);

    if (animate) {
      rightBody.classList.remove('is-pane-enter');
      void rightBody.offsetWidth;
      rightBody.classList.add('is-pane-enter');
      const clearAnim = () => rightBody.classList.remove('is-pane-enter');
      rightBody.addEventListener('animationend', clearAnim, { once: true });
      setTimeout(clearAnim, 220);
    }

    if (scrollRoleCtxId) {
      requestAnimationFrame(() => {
        const card = rightBody.querySelector(`[data-role-ctx-card="${CSS.escape(scrollRoleCtxId)}"]`);
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
    return true;
  }

  function bindSubagentDelegationEvents(scopeEl) {
    if (!scopeEl) return;
    scopeEl.querySelectorAll('[data-enter-subagent]').forEach((btn) => {
      if (btn.dataset.subEnterBound) return;
      btn.dataset.subEnterBound = '1';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const subId = btn.getAttribute('data-enter-subagent') || '';
        if (subId) enterSubagentView(subId, { focusComposer: false });
      });
    });
    scopeEl.querySelectorAll('[data-reuse-subagent]').forEach((btn) => {
      if (btn.dataset.subReuseBound) return;
      btn.dataset.subReuseBound = '1';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const subId = btn.getAttribute('data-reuse-subagent') || '';
        if (subId) enterSubagentView(subId, { focusComposer: true });
      });
    });
    scopeEl.querySelectorAll('[data-stop-subagent]').forEach((btn) => {
      if (btn.dataset.subStopBound) return;
      btn.dataset.subStopBound = '1';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const subId = btn.getAttribute('data-stop-subagent') || '';
        if (subId) handleStopSubagent(subId);
      });
    });
  }

  function bindSubagentBreadcrumbEvents(scopeEl) {
    if (!scopeEl) return;
    const backBtn = scopeEl.querySelector('#acBtnSubagentBack');
    if (backBtn && !backBtn.dataset.subBackBound) {
      backBtn.dataset.subBackBound = '1';
      backBtn.addEventListener('click', () => returnToParentRoom());
    }
    const syncBtn = scopeEl.querySelector('#acBtnSubSyncParent');
    if (syncBtn && !syncBtn.dataset.subSyncBound) {
      syncBtn.dataset.subSyncBound = '1';
      syncBtn.addEventListener('click', () => {
        const sid = syncBtn.getAttribute('data-sync-subagent') || activeRoomId;
        if (sid) handleSyncSubagentToParent(sid);
      });
    }
    const newSibBtn = scopeEl.querySelector('#acBtnSubNewSibling');
    if (newSibBtn && !newSibBtn.dataset.subNewSibBound) {
      newSibBtn.dataset.subNewSibBound = '1';
      newSibBtn.addEventListener('click', () => {
        const curRm = activeRoom();
        const pid = (isSubagentRoom(curRm) ? curRm.parentRoomId : '') || activeSubagentParentId || '';
        openSubagentDispatchModal({ defaultForceNew: true, parentRoomId: pid, enterAfterDispatch: true });
      });
    }
    bindSubagentDelegationEvents(scopeEl);
  }

  function bindStreamEvents(streamEl) {
    if (!streamEl) return;
    bindSubagentDelegationEvents(streamEl);

    streamEl.querySelectorAll('[data-toggle-trace]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-toggle-trace');
        const willOpen = !openTraceIds.has(id);
        if (willOpen) openTraceIds.add(id);
        else openTraceIds.delete(id);
        btn.closest('.ac-steps-wrap, .ac-trace-card')?.classList.toggle('open', willOpen);
        const arrow = btn.querySelector('.ac-steps-arrow');
        if (arrow) arrow.textContent = willOpen ? '▾' : '▸';
      });
    });

    streamEl.querySelectorAll('[data-undo-divider]').forEach((btn) => {
      btn.addEventListener('click', () => handleUndoDivider(btn.getAttribute('data-undo-divider')));
    });

    streamEl.querySelectorAll('[data-toggle-segment]').forEach((btn) => {
      if (btn.dataset.segBound) return;
      btn.dataset.segBound = '1';
      btn.addEventListener('click', () => {
        const divId = btn.getAttribute('data-toggle-segment') || '';
        if (divId) toggleArchivedSegmentInPlace(divId);
      });
    });

    streamEl.querySelectorAll('[data-reply-msg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        addReplyQuoteInPlace({
          id: btn.getAttribute('data-reply-msg'),
          sender: btn.getAttribute('data-reply-sender'),
          excerpt: btn.getAttribute('data-reply-excerpt'),
          time: btn.getAttribute('data-reply-time'),
          roleId: btn.getAttribute('data-reply-role'),
        });
      });
    });

    streamEl.querySelectorAll('[data-expand-history]').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleExpandRoomHistory(btn.getAttribute('data-expand-history') || 'step');
      });
    });

    streamEl.querySelectorAll('[data-toggle-long-msg]').forEach((btn) => {
      if (btn.dataset.longToggleBound) return;
      btn.dataset.longToggleBound = '1';
      btn.addEventListener('click', () => {
        toggleLongMessageInPlace(btn.getAttribute('data-toggle-long-msg') || '', btn);
      });
    });

    streamEl.querySelectorAll('[data-jump-msg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        flashMessageInDom(btn.getAttribute('data-jump-msg'));
      });
    });

    streamEl.querySelectorAll('[data-insert-at]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        insertAtText(btn.getAttribute('data-insert-at'));
      });
    });

    streamEl.querySelectorAll('[data-approve-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const msgId = btn.getAttribute('data-approve-btn');
        const decision = btn.getAttribute('data-decision');
        const digest = btn.getAttribute('data-approve-digest') || '';
        const sel = streamEl.querySelector(`[data-approve-scope="${CSS.escape(msgId)}"]`);
        handleApprove(msgId, decision, sel?.value || 'once', digest);
      });
    });

    streamEl.querySelectorAll('[data-cancel-msg]').forEach((btn) => {
      btn.addEventListener('click', () => handleCancelSubagent(btn.getAttribute('data-cancel-msg')));
    });

    streamEl.querySelectorAll('[data-retry-msg]').forEach((btn) => {
      if (btn.dataset.retryBound) return;
      btn.dataset.retryBound = '1';
      btn.addEventListener('click', () => handleRetryMessage(btn.getAttribute('data-retry-msg'), btn));
    });

    streamEl.querySelectorAll('[data-fork-msg]').forEach((btn) => {
      if (btn.dataset.forkBound) return;
      btn.dataset.forkBound = '1';
      btn.addEventListener('click', () => handleForkMessage(btn.getAttribute('data-fork-msg'), btn));
    });

    streamEl.querySelectorAll('[data-edit-user-msg]').forEach((btn) => {
      if (btn.dataset.editMsgBound) return;
      btn.dataset.editMsgBound = '1';
      btn.addEventListener('click', () => handleEditUserMessage(btn.getAttribute('data-edit-user-msg') || ''));
    });

    streamEl.querySelectorAll('[data-ac-copy]').forEach((btn) => {
      if (btn.dataset.copyBound) return;
      btn.dataset.copyBound = '1';
      btn.addEventListener('click', () => {
        const msg = btn.getAttribute('data-ac-copy-msg') || '已复制到剪贴板';
        copyTextSafe(btn.getAttribute('data-ac-copy') || '', msg);
        flashCopyIconFeedback(btn);
      });
    });
    hydrateHtmlPreviewCards(streamEl);

    streamEl.querySelectorAll('[data-chat-lightbox-url]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const url = btn.getAttribute('data-chat-lightbox-url') || '';
        const title = btn.getAttribute('data-chat-lightbox-title') || '图片预览';
        if (url) openChatLightbox(url, title);
      });
    });

    streamEl.querySelectorAll('[data-cite-artifact-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-cite-artifact-id') || '';
        const label = btn.getAttribute('data-cite-artifact-label') || '📎 附件';
        const category = btn.getAttribute('data-cite-artifact-category') || 'file';
        if (!id) return;
        insertAttachmentChipInComposer({ id, label, category });
        toast(`已引用 ${label}`, 'info');
      });
    });

    streamEl.querySelectorAll('[data-enter-spawn-channel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-enter-spawn-channel') || '';
        if (rid) selectChannelInPlace(rid);
      });
    });

    streamEl.querySelectorAll('[data-spawn-rename-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cardKey = btn.getAttribute('data-spawn-card-key') || '';
        const curName = btn.getAttribute('data-spawn-cur-name') || '';
        if (!cardKey) return;
        editingSpawnCardKey = cardKey;
        editingSpawnDraftName = curName;
        render({ preserveFocus: false });
        const inp = hostEl.querySelector('[data-spawn-rename-input]');
        if (inp) {
          inp.focus();
          inp.select();
        }
      });
    });

    streamEl.querySelectorAll('[data-spawn-title-dbl]').forEach((el) => {
      el.addEventListener('dblclick', () => {
        const cardKey = el.getAttribute('data-spawn-card-key') || '';
        const curName = el.getAttribute('data-spawn-cur-name') || '';
        if (!cardKey) return;
        editingSpawnCardKey = cardKey;
        editingSpawnDraftName = curName;
        render({ preserveFocus: false });
        const inp = hostEl.querySelector('[data-spawn-rename-input]');
        if (inp) {
          inp.focus();
          inp.select();
        }
      });
    });

    streamEl.querySelectorAll('[data-dot-report-prompt]').forEach((btn) => {
      if (btn.dataset.dotRptBound) return;
      btn.dataset.dotRptBound = '1';
      btn.addEventListener('click', () => {
        const promptText = btn.getAttribute('data-dot-report-prompt') || '';
        if (!promptText) return;
        const comp = hostEl.querySelector('#acComposer');
        if (!comp) return;
        if (sending) {
          comp.textContent = promptText;
          syncRichComposerState(comp);
          focusRichComposerEnd(comp);
          toast('当前正在回复中，已为你填入输入框', 'info');
          return;
        }
        btn.classList.add('is-triggered');
        setTimeout(() => btn.classList.remove('is-triggered'), 900);
        comp.textContent = promptText;
        composerText = promptText;
        composerHtml = esc(promptText);
        syncRichComposerState(comp);
        handleSend();
      });
    });

    streamEl.querySelectorAll('[data-quick-prompt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prompt = btn.getAttribute('data-quick-prompt') || '';
        if (!prompt) return;
        const comp = hostEl.querySelector('#acComposer');
        if (comp) {
          comp.textContent = prompt;
          syncRichComposerState(comp);
          focusRichComposerEnd(comp);
        }
      });
    });

    streamEl.querySelectorAll('[data-go-ai-config]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-go-ai-config') || 'agent-settings';
        ctx?.navigate?.(target);
      });
    });

    streamEl.querySelectorAll('[data-panel-nav-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetView = btn.getAttribute('data-panel-nav-view') || '';
        if (targetView) ctx?.navigate?.(targetView);
      });
    });

    bindGenUiInteractions(streamEl, {
      onNavigate: (view) => ctx?.navigate?.(view),
      onSendPrompt: (promptText) => {
        const comp = hostEl.querySelector('#acComposer');
        if (comp && promptText) {
          comp.textContent = promptText;
          composerText = promptText;
          composerHtml = esc(promptText);
          handleSend();
        }
      },
      onCopy: (txt) => copyTextSafe(txt),
    });

    streamEl.querySelectorAll('[data-finish-reveal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mid = btn.getAttribute('data-finish-reveal') || '';
        if (mid) finishStreamRevealNow(mid);
      });
    });

    streamEl.querySelectorAll('.ac-msg.agent .ac-msg-bubble').forEach((bub) => {
      if (bub.dataset.dblFinishBound) return;
      bub.dataset.dblFinishBound = '1';
      bub.addEventListener('dblclick', () => {
        const mid = bub.closest('.ac-msg')?.getAttribute('data-msg-id') || '';
        if (mid && revealStates.has(mid)) {
          finishStreamRevealNow(mid);
        }
      });
    });

    if (!streamEl.dataset.scrollTrackBound) {
      streamEl.dataset.scrollTrackBound = '1';
      streamEl.addEventListener(
        'scroll',
        () => {
          const dist = streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight;
          userDetachedScroll = dist > 88;
          syncScrollBottomPill();
        },
        { passive: true }
      );
    }

    const sbBtn = hostEl.querySelector('#acScrollBottomBtn');
    if (sbBtn && !sbBtn.dataset.sbBound) {
      sbBtn.dataset.sbBound = '1';
      sbBtn.addEventListener('click', () => {
        const curS = hostEl.querySelector('#acStream');
        userDetachedScroll = false;
        if (curS) {
          curS.scrollTo({ top: curS.scrollHeight, behavior: 'smooth' });
        }
        syncScrollBottomPill();
      });
    }

    ensureThinkingClockRunning();
    syncScrollBottomPill();
  }

  function updateChatStageInPlace({ scrollBottom = false, stickIfNearBottom = false, forceStream = false } = {}) {
    if (destroyed || pageMode !== 'chat') return false;
    const streamEl = hostEl.querySelector('#acStream');
    if (!streamEl || lastRenderedRoomId !== activeRoomId) {
      render({ preserveFocus: false, scrollBottom });
      return false;
    }

    const prevScrollTop = streamEl.scrollTop;
    const wasNearBottom = streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight <= 80;
    const parts = renderChatWorkspace({ stagePartsOnly: true });

    // 1. Update #acStream ONLY if message signature actually changed (zero jitter during idle polls!)
    const nextSig = computeStreamSignature();
    if (forceStream || nextSig !== lastRenderedStreamSig) {
      lastRenderedStreamSig = nextSig;
      streamEl.innerHTML = parts.streamInnerHtml;
      bindStreamEvents(streamEl);
      if (scrollBottom || (stickIfNearBottom && wasNearBottom)) {
        streamEl.scrollTop = streamEl.scrollHeight;
      } else {
        streamEl.scrollTop = prevScrollTop;
      }
    } else if (scrollBottom) {
      streamEl.scrollTop = streamEl.scrollHeight;
    }

    // 2. Update subagent breadcrumb, subagent bar, activity banner, and stage header context radar strip in-place
    const bcSlot = hostEl.querySelector('#acSubagentBreadcrumbSlot');
    if (bcSlot && typeof parts.subagentBreadcrumbHtml === 'string' && bcSlot.innerHTML !== parts.subagentBreadcrumbHtml) {
      bcSlot.innerHTML = parts.subagentBreadcrumbHtml;
      bindSubagentBreadcrumbEvents(bcSlot);
    }

    const subSlot = hostEl.querySelector('#acSubagentSlot');
    if (subSlot && subSlot.innerHTML !== parts.subagentBarHtml) {
      subSlot.innerHTML = parts.subagentBarHtml;
      subSlot.querySelectorAll('[data-cancel-msg]').forEach((btn) => {
        btn.addEventListener('click', () => handleCancelSubagent(btn.getAttribute('data-cancel-msg')));
      });
    }

    const actSlot = hostEl.querySelector('#acActivitySlot');
    if (actSlot && actSlot.innerHTML !== parts.activityBannerHtml) {
      actSlot.innerHTML = parts.activityBannerHtml;
    }

    const ctxSlot = hostEl.querySelector('#acStageCtxSlot');
    if (ctxSlot && ctxSlot.innerHTML !== parts.stageCtxStripHtml) {
      ctxSlot.innerHTML = parts.stageCtxStripHtml;
      ctxSlot.querySelectorAll('[data-inspect-role-ctx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const rid = btn.getAttribute('data-inspect-role-ctx') || '';
          const wasCollapsed = inspectorCollapsed;
          inspectRoleId = '';
          rightTab = 'context';
          highlightedCtxRoleId = rid;
          updateRightInspectorInPlace({ animate: !wasCollapsed, scrollRoleCtxId: rid });
          if (wasCollapsed) {
            requestAnimationFrame(() => {
              inspectorCollapsed = false;
              const wb = hostEl.querySelector('.ac-workbench');
              const rightPane = hostEl.querySelector('.ac-pane-right');
              const toggleBtn = hostEl.querySelector('#acBtnToggleRight');
              if (wb) wb.classList.remove('inspector-collapsed', 'is-right-collapsed');
              if (rightPane) rightPane.setAttribute('aria-hidden', 'false');
              if (toggleBtn) {
                toggleBtn.classList.remove('is-collapsed');
                toggleBtn.setAttribute('title', '折叠右侧栏');
                toggleBtn.setAttribute('aria-label', '折叠右侧栏');
              }
            });
          }
        });
      });
    }

    // 3. Refresh right inspector in-place (skip only if user is actively typing inside #acTodoQuickInput)
    const activeEl = document.activeElement;
    if (!activeEl || activeEl.id !== 'acTodoQuickInput') {
      updateRightInspectorInPlace({ animate: false });
    }
    return true;
  }

  function bindEvents() {
    // Settings 5-tab switcher (roles | skills | engine | mcp | proactive)
    hostEl.querySelectorAll('[data-settings-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.getAttribute('data-settings-tab') || 'roles';
        settingsTab = ['roles', 'skills', 'engine', 'mcp', 'proactive'].includes(nextTab) ? nextTab : 'roles';
        if (settingsTab === 'mcp' && !mcpData && !mcpLoading) {
          fetchMcpOverview();
        }
        if (settingsTab === 'skills' && !skillsLoaded) {
          fetchSkills();
        }
        render({ preserveFocus: false });
      });
    });

    if (pageMode === 'settings' && settingsTab === 'proactive') {
      const pHost = hostEl.querySelector('#acProactiveSettingsHost');
      if (pHost) {
        try {
          proactiveSettingsHandle?.destroy?.();
        } catch {
          // ignore
        }
        proactiveSettingsHandle = mountProactiveSettingsSection(pHost, { toast });
      }
    } else if (proactiveSettingsHandle) {
      try {
        proactiveSettingsHandle.destroy?.();
      } catch {
        // ignore
      }
      proactiveSettingsHandle = null;
    }

    if (pageMode === 'settings' && settingsTab === 'roles') {
      const rmHost = hostEl.querySelector('#acRoleMemoryHost');
      if (rmHost) {
        try {
          roleMemoryPanelHandle?.destroy?.();
        } catch {
          // ignore
        }
        const rmRoleId = rmHost.getAttribute('data-role-id') || 'chief';
        const rmRoleName = rmHost.getAttribute('data-role-name') || rmRoleId;
        roleMemoryPanelHandle = mountRoleMemoryPanel(rmHost, {
          roleId: rmRoleId,
          roleName: rmRoleName,
          toast,
        });
      }
    } else if (roleMemoryPanelHandle) {
      try {
        roleMemoryPanelHandle.destroy?.();
      } catch {
        // ignore
      }
      roleMemoryPanelHandle = null;
    }

    // Unified Skill Pool Center events
    hostEl.querySelector('#acSkillSearchInput')?.addEventListener('input', (e) => {
      skillsSearchQuery = e.target.value;
      render({ preserveFocus: true });
    });

    hostEl.querySelectorAll('[data-sk-cat-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        skillsCategoryFilter = btn.getAttribute('data-sk-cat-filter') || 'all';
        render({ preserveFocus: false });
      });
    });

    hostEl.querySelector('#acBtnNewSkill')?.addEventListener('click', () => {
      openSkillEditorDrawer({ isNew: true });
    });

    hostEl.querySelectorAll('[data-sk-empty-new]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openSkillEditorDrawer({ isNew: true });
      });
    });

    hostEl.querySelector('#acBtnImportSkillMd')?.addEventListener('click', () => {
      openSkillEditorDrawer({ isNew: true, showImport: true });
    });

    hostEl.querySelectorAll('[data-sk-empty-import]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openSkillEditorDrawer({ isNew: true, showImport: true });
      });
    });

    hostEl.querySelectorAll('[data-sk-card-open]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target?.closest?.('button')) return;
        const sid = card.getAttribute('data-sk-card-open') || '';
        const sk = skillsList.find((x) => x.id === sid);
        if (sk) {
          selectedSkillId = sk.id;
          openSkillEditorDrawer({ skill: sk });
        }
      });
    });

    hostEl.querySelectorAll('[data-sk-card-edit]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sid = btn.getAttribute('data-sk-card-edit') || '';
        const sk = skillsList.find((x) => x.id === sid);
        if (sk) {
          selectedSkillId = sk.id;
          openSkillEditorDrawer({ skill: sk });
        }
      });
    });

    hostEl.querySelectorAll('[data-sk-card-roles]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sid = btn.getAttribute('data-sk-card-roles') || '';
        const sk = skillsList.find((x) => x.id === sid);
        if (sk) {
          selectedSkillId = sk.id;
          openSkillEditorDrawer({ skill: sk, focusRoles: true });
        }
      });
    });

    hostEl.querySelectorAll('[data-sk-del-ask]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        skillConfirmDeleteId = btn.getAttribute('data-sk-del-ask') || '';
        render({ preserveFocus: true });
      });
    });

    hostEl.querySelectorAll('[data-sk-del-cancel]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        skillConfirmDeleteId = '';
        render({ preserveFocus: true });
      });
    });

    hostEl.querySelectorAll('[data-sk-del-confirm]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sid = btn.getAttribute('data-sk-del-confirm') || '';
        if (sid) handleDeleteSkill(sid);
      });
    });

    hostEl.querySelector('#acBtnOpenMcpToolsModal')?.addEventListener('click', openMcpToolsModal);
    hostEl.querySelector('#acBtnOpenMcpConnectDrawer')?.addEventListener('click', openMcpConnectDrawer);

    hostEl.querySelectorAll('[data-quick-prompt]').forEach((btn) => {
      if (btn.dataset.qpBound) return;
      btn.dataset.qpBound = '1';
      btn.addEventListener('click', () => {
        const promptText = btn.getAttribute('data-quick-prompt') || '';
        const comp = hostEl.querySelector('#acComposer');
        if (!promptText || !comp) return;
        comp.textContent = promptText;
        syncRichComposerState(comp);
        focusRichComposerEnd(comp);
      });
    });

    // Role <-> Skill Pool & Role <-> MCP two-way link events
    hostEl.querySelectorAll('[data-role-unbind-skill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.getAttribute('data-role-unbind-skill') || '';
        const rid = btn.getAttribute('data-role-id') || getActiveSelectedRoleId();
        if (sid && rid) handleToggleRoleSkillBinding(rid, sid, false);
      });
    });

    hostEl.querySelector('#acBtnRoleOpenSkillPool')?.addEventListener('click', () => {
      syncRoleDetailDraftFromDom();
      const rid = hostEl.querySelector('#acBtnRoleOpenSkillPool')?.getAttribute('data-role-id') || getActiveSelectedRoleId();
      const roleObj = roles.find((r) => r.id === rid);
      if (roleObj) openRoleSkillPoolModal(roleObj);
    });

    hostEl.querySelector('#acBtnRoleOpenSkillCenter')?.addEventListener('click', () => {
      settingsTab = 'skills';
      if (!skillsLoaded) fetchSkills();
      render({ preserveFocus: false });
    });

    hostEl.querySelector('#acBtnRoleOpenMcpCenter')?.addEventListener('click', () => {
      settingsTab = 'mcp';
      if (!mcpData && !mcpLoading) fetchMcpOverview();
      render({ preserveFocus: false });
    });

    hostEl.querySelectorAll('[data-role-toggle-mcp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.getAttribute('data-role-toggle-mcp') || '';
        const rid = btn.getAttribute('data-role-id') || getActiveSelectedRoleId();
        if (sid && rid) handleToggleRoleMcpServer(sid, rid);
      });
    });

    // Usage 2-tab switcher (models | quota)
    hostEl.querySelectorAll('[data-usage-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.getAttribute('data-usage-tab') || 'models';
        usageTab = ['models', 'quota'].includes(nextTab) ? nextTab : 'models';
        render({ preserveFocus: false });
      });
    });

    // Secret mask eye toggle (anti-autofill masked text input)
    hostEl.querySelectorAll('[data-toggle-secret]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.getAttribute('data-toggle-secret') || '';
        if (!targetId) return;
        const inp = hostEl.querySelector(`#${CSS.escape(targetId)}`);
        if (!inp) return;
        const nextReveal = !revealedSecretIds.has(targetId);
        if (nextReveal) revealedSecretIds.add(targetId);
        else revealedSecretIds.delete(targetId);
        inp.classList.toggle('is-revealed', nextReveal);
        inp.classList.toggle('ac-secret-mask', !nextReveal);
        btn.innerHTML = nextReveal ? AC_ICONS.eyeOff : AC_ICONS.eye;
        btn.setAttribute('title', nextReveal ? '隐藏明文' : '显示明文');
        btn.setAttribute('aria-label', nextReveal ? '隐藏明文' : '显示明文');
      });
    });

    // Master-Detail Role Management events
    const roleSearchEl = hostEl.querySelector('#acRoleSearchInput');
    if (roleSearchEl) {
      roleSearchEl.addEventListener('input', (e) => {
        roleSearchQuery = e.target.value;
        render({ preserveFocus: true });
      });
    }

    hostEl.querySelectorAll('[data-select-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-select-role') || '';
        if (!rid || rid === getActiveSelectedRoleId()) return;
        focusedRoleId = rid;
        roleDetailDraft = null;
        roleDetailAvatarGroup = '全部';
        render({ preserveFocus: true });
      });
    });

    hostEl.querySelector('#acRdKeywords')?.addEventListener('input', (e) => {
      if (roleDetailDraft) roleDetailDraft.keywordsText = e.target.value;
      const previewEl = hostEl.querySelector('#acRdKeywordsPreview');
      if (previewEl) {
        const kws = String(e.target.value || '')
          .split(/[,，\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        previewEl.innerHTML = kws.length
          ? `${kws.slice(0, 7).map((k) => renderHashLabel(k, { tone: 'indigo' })).join('')}${kws.length > 7 ? `<span class="ac-pill">+${kws.length - 7}</span>` : ''}`
          : `<span style="font-size:11px;color:var(--text-muted);">未设置关键词</span>`;
      }
    });

    hostEl.querySelector('#acRdName')?.addEventListener('input', (e) => {
      if (roleDetailDraft) roleDetailDraft.name = e.target.value;
      const previewName = hostEl.querySelector('#acRdPreviewName');
      if (previewName) {
        previewName.textContent = e.target.value.trim() || getActiveSelectedRoleId() || '角色';
      }
    });

    hostEl.querySelector('#acEngineConnFold')?.addEventListener('toggle', (e) => {
      engineConnEditOpen = Boolean(e.target?.open);
    });
    hostEl.querySelectorAll('[data-open-engine-conn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-open-engine-conn') || '';
        const fold = hostEl.querySelector('#acEngineConnFold');
        if (fold) {
          fold.open = true;
          engineConnEditOpen = true;
          fold.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          const focusId = target === 'gateway' ? '#acCfgGatewayUrl' : '#acCfgUrl';
          setTimeout(() => hostEl.querySelector(focusId)?.focus(), 80);
        }
      });
    });
    hostEl.querySelector('#acBtnGoModels')?.addEventListener('click', () => {
      ctx?.navigate?.('agent-usage', { tab: 'models' });
    });
    hostEl.querySelectorAll('[data-pref-cont]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-pref-cont');
        const hidden = hostEl.querySelector('#acCfgContSec');
        if (hidden && val) hidden.value = val;
        hostEl.querySelectorAll('[data-pref-cont]').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });
    hostEl.querySelectorAll('[data-pref-idle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-pref-idle');
        const hidden = hostEl.querySelector('#acCfgIdleMin');
        if (hidden && val) hidden.value = val;
        hostEl.querySelectorAll('[data-pref-idle]').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });
    hostEl.querySelectorAll('[data-pref-budget]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-pref-budget');
        const hidden = hostEl.querySelector('#acCfgBudget');
        if (hidden && val) hidden.value = val;
        hostEl.querySelectorAll('[data-pref-budget]').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });
    hostEl.querySelector('#acCfgEgm')?.addEventListener('change', (e) => {
      const lbl = hostEl.querySelector('.ac-engine-switch-lbl');
      if (lbl) lbl.textContent = e.target.checked ? '已开启' : '已关闭（推荐）';
    });

    hostEl.querySelector('#acBtnTestGateway')?.addEventListener('click', handleProbeGateway);

    hostEl.querySelector('#acBtnToggleGwKeyEdit')?.addEventListener('click', () => {
      gwKeyEditOpen = true;
      render({ preserveFocus: false });
    });

    hostEl.querySelector('#acBtnCancelGwKeyEdit')?.addEventListener('click', () => {
      gwKeyEditOpen = false;
      render({ preserveFocus: false });
    });

    // Chat right inspector top context micro-telemetry toggle
    hostEl.querySelector('#acBtnTaskCtxToggle')?.addEventListener('click', () => {
      taskCtxDetailOpen = !taskCtxDetailOpen;
      const detailEl = hostEl.querySelector('#acTaskCtxDetail');
      const btnEl = hostEl.querySelector('#acBtnTaskCtxToggle');
      const caretEl = hostEl.querySelector('#acTaskCtxCaret');
      if (detailEl) detailEl.classList.toggle('open', taskCtxDetailOpen);
      if (btnEl) {
        btnEl.classList.toggle('is-open', taskCtxDetailOpen);
        btnEl.setAttribute('aria-expanded', String(taskCtxDetailOpen));
      }
      if (caretEl) caretEl.textContent = taskCtxDetailOpen ? '▾' : '▸';
    });

    hostEl.querySelectorAll('[data-toggle-role-avatar]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-toggle-role-avatar') || '';
        openRoleAvatarPickerId = openRoleAvatarPickerId === rid ? '' : rid;
        inlineAvatarGroup = '全部';
        render({ preserveFocus: true });
      });
    });

    hostEl.querySelectorAll('[data-inline-avatar-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        inlineAvatarGroup = btn.getAttribute('data-inline-avatar-group') || '全部';
        render({ preserveFocus: true });
      });
    });

    hostEl.querySelectorAll('[data-save-role-avatar]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-target-role') || '';
        const avVal = btn.getAttribute('data-save-role-avatar') || '';
        handleChangeRoleAvatar(rid, avVal);
      });
    });

    // Tab 2: ⏰ 定时任务 delegated events
    hostEl.querySelectorAll('[data-sched-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        schedEngineFilter = btn.getAttribute('data-sched-filter') || 'all';
        render({ preserveFocus: true });
      });
    });

    hostEl.querySelector('#acBtnSchedRefresh')?.addEventListener('click', () => fetchSchedules());
    hostEl.querySelector('#acBtnSchedRetry')?.addEventListener('click', () => fetchSchedules());

    hostEl.querySelector('#acBtnSchedToggleForm')?.addEventListener('click', () => {
      resetSchedForm();
      schedFormMode = 'add';
      openScheduleFormModal();
    });

    hostEl.querySelector('#acBtnSchedEmptyNew')?.addEventListener('click', () => {
      resetSchedForm();
      schedFormMode = 'add';
      openScheduleFormModal();
    });

    hostEl.querySelector('#acBtnSchedCancelTop')?.addEventListener('click', () => {
      resetSchedForm();
      render();
    });
    hostEl.querySelector('#acBtnSchedCancelBottom')?.addEventListener('click', () => {
      resetSchedForm();
      render();
    });

    hostEl.querySelectorAll('[data-go-studio]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (typeof ctx?.navigate === 'function') {
          ctx.navigate('agent-settings', { section: 'dsh' });
        }
      });
    });

    hostEl.querySelectorAll('[data-sched-tpl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncSchedDraftFromDom();
        const tpl = SCHED_TEMPLATES.find((t) => t.id === btn.getAttribute('data-sched-tpl'));
        if (!tpl) return;
        schedFormDraft = {
          ...schedFormDraft,
          engine: tpl.engine,
          name: tpl.name,
          goal: tpl.goal,
          scheduleType: tpl.scheduleType || schedFormDraft.scheduleType || 'daily',
          freq: tpl.freq || tpl.scheduleType || 'daily',
          kind: tpl.kind || 'custom',
          cronExpr: tpl.cronExpr || schedFormDraft.cronExpr || '*/30 * * * *',
          time: tpl.time || schedFormDraft.time || '09:00',
          weekday: tpl.weekday !== undefined ? String(tpl.weekday) : schedFormDraft.weekday,
          targetType: tpl.targetType || schedFormDraft.targetType || 'room_message',
          roleId: tpl.roleId || schedFormDraft.roleId || 'chief',
          effort: tpl.effort || 'medium',
        };
        render();
      });
    });

    hostEl.querySelectorAll('[data-sched-engine]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        syncSchedDraftFromDom();
        const nextEng = btn.getAttribute('data-sched-engine') === 'dsh' ? 'dsh' : 'local';
        schedFormDraft.engine = nextEng;
        if (nextEng === 'dsh' && !['daily', 'weekdays', 'weekly', 'once'].includes(schedFormDraft.freq)) {
          schedFormDraft.freq = ['daily', 'weekdays', 'weekly', 'once'].includes(schedFormDraft.scheduleType)
            ? schedFormDraft.scheduleType
            : 'daily';
        }
        if (nextEng === 'dsh' && !schedFormDraft.model) {
          schedFormDraft.model = config?.defaultAcpModel || models[0]?.id || 'antigravity/gemini-4-neon';
        }
        render();
      });
    });

    const schedFormEl = hostEl.querySelector('#acSchedForm');
    if (schedFormEl) {
      const liveTextFields = [
        ['name', '#acSchedName'],
        ['goal', '#acSchedGoal'],
        ['cronExpr', '#acSchedCron'],
        ['intervalMinutes', '#acSchedInterval'],
        ['time', '#acSchedTime'],
        ['date', '#acSchedDate'],
        ['weekday', '#acSchedWeekday'],
        ['roomId', '#acSchedRoomId'],
        ['roleId', '#acSchedRoleId'],
        ['model', '#acSchedModel'],
        ['effort', '#acSchedEffort'],
      ];
      for (const [k, sel] of liveTextFields) {
        const el = schedFormEl.querySelector(sel);
        if (!el) continue;
        const onUpd = (e) => {
          schedFormDraft[k] = e.target.value;
        };
        el.addEventListener('input', onUpd);
        el.addEventListener('change', onUpd);
      }
      schedFormEl.querySelector('#acSchedEnabled')?.addEventListener('change', (e) => {
        schedFormDraft.enabled = Boolean(e.target.checked);
      });
      schedFormEl.querySelector('#acSchedType')?.addEventListener('change', (e) => {
        syncSchedDraftFromDom();
        if (schedFormDraft.engine === 'dsh') {
          schedFormDraft.freq = e.target.value;
        } else {
          schedFormDraft.scheduleType = e.target.value;
        }
        render();
      });
      schedFormEl.querySelector('#acSchedTargetType')?.addEventListener('change', (e) => {
        syncSchedDraftFromDom();
        schedFormDraft.targetType = e.target.value;
        render();
      });
      schedFormEl.querySelector('#acSchedKind')?.addEventListener('change', (e) => {
        syncSchedDraftFromDom();
        schedFormDraft.kind = e.target.value;
        render();
      });
      schedFormEl.addEventListener('submit', (e) => {
        e.preventDefault();
        handleSubmitScheduleForm();
      });
    }

    hostEl.querySelectorAll('[data-sched-run]').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleRunScheduleNow(
          btn.getAttribute('data-sched-run'),
          btn.getAttribute('data-sched-engine') || 'local'
        );
      });
    });

    hostEl.querySelectorAll('[data-sched-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleToggleSchedule(
          btn.getAttribute('data-sched-toggle'),
          btn.getAttribute('data-sched-engine') || 'local',
          btn.getAttribute('data-sched-next-enabled') === '1'
        );
      });
    });

    hostEl.querySelectorAll('[data-sched-runs]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-sched-runs');
        const eng = btn.getAttribute('data-sched-engine') || 'local';
        const key = `${eng}:${id}`;
        if (schedExpandedRunsKey === key) {
          schedExpandedRunsKey = '';
          render({ preserveFocus: true });
        } else {
          schedExpandedRunsKey = key;
          fetchScheduleRuns(id, eng);
        }
      });
    });

    hostEl.querySelectorAll('[data-sched-runs-refresh]').forEach((btn) => {
      btn.addEventListener('click', () => {
        fetchScheduleRuns(
          btn.getAttribute('data-sched-runs-refresh'),
          btn.getAttribute('data-sched-engine') || 'local'
        );
      });
    });

    hostEl.querySelectorAll('[data-sched-run-detail]').forEach((btn) => {
      btn.addEventListener('click', () => {
        toggleScheduleRunDetail(
          btn.getAttribute('data-sched-run-detail'),
          btn.getAttribute('data-sched-engine') || 'local'
        );
      });
    });

    hostEl.querySelectorAll('[data-sched-jump-room]').forEach((btn) => {
      btn.addEventListener('click', () => {
        jumpToScheduledRoomMessage(
          btn.getAttribute('data-sched-jump-room'),
          btn.getAttribute('data-sched-jump-msg') || ''
        );
      });
    });

    hostEl.querySelectorAll('[data-sched-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-sched-edit');
        const eng = btn.getAttribute('data-sched-engine') || 'local';
        const item = (schedulesData?.items || []).find((x) => x.id === id && x.engine === eng);
        if (!item) return;
        schedFormMode = 'edit';
        schedFormEditingId = item.id;
        schedOriginalEngine = item.engine === 'dsh' ? 'dsh' : 'local';
        schedFormDraft = {
          engine: item.engine === 'dsh' ? 'dsh' : 'local',
          name: item.name || '',
          goal: item.goal || '',
          scheduleType: item.scheduleType || item.freq || 'daily',
          freq: item.freq || item.scheduleType || 'daily',
          kind: item.kind || 'custom',
          cronExpr: item.cronExpr || '*/30 * * * *',
          intervalMinutes: String(item.intervalMinutes || 30),
          time: item.time || item.timeHm || '09:00',
          date: item.date || tomorrowShanghaiYmd(),
          weekday: String(item.weekday ?? 1),
          targetType: item.targetType && item.targetType !== 'dsh_desk' ? item.targetType : 'room_message',
          roomId: item.roomId || activeRoomId || rooms[0]?.id || '',
          roleId: item.roleId || 'chief',
          model: item.model || '',
          effort: item.effort || 'medium',
          enabled: Boolean(item.enabled),
        };
        openScheduleFormModal();
      });
    });

    hostEl.querySelectorAll('[data-sched-del-ask]').forEach((btn) => {
      btn.addEventListener('click', () => {
        schedConfirmDeleteKey = btn.getAttribute('data-sched-del-ask') || '';
        render({ preserveFocus: true });
      });
    });

    hostEl.querySelectorAll('[data-sched-del-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        schedConfirmDeleteKey = '';
        render({ preserveFocus: true });
      });
    });

    hostEl.querySelectorAll('[data-sched-del-confirm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleDeleteSchedule(
          btn.getAttribute('data-sched-del-confirm'),
          btn.getAttribute('data-sched-engine') || 'local'
        );
      });
    });

    // Tab 4: MCP 服务卡片授权、图标与自定义服务 delegated events
    hostEl.querySelector('#acBtnMcpRefresh')?.addEventListener('click', () => fetchMcpOverview());
    hostEl.querySelector('#acBtnMcpRetry')?.addEventListener('click', () => fetchMcpOverview());
    hostEl.querySelector('#acBtnMcpRetryEmpty')?.addEventListener('click', () => fetchMcpOverview());
    hostEl.querySelector('#acBtnAddMcpServer')?.addEventListener('click', () => openMcpServerEditorDrawer(null));

    hostEl.querySelectorAll('img[data-mcp-ico-fallback]').forEach((img) => {
      img.addEventListener('error', () => {
        const sid = img.getAttribute('data-mcp-ico-fallback') || '';
        const srv = (mcpData?.mcpServers || []).find((s) => s.id === sid);
        const btn = img.closest('.ac-mcp-server-ico-btn');
        const inner = img.closest('.ac-mcp-server-ico-inner');
        if (btn) btn.classList.remove('has-custom-img');
        if (inner) inner.innerHTML = getMcpServerIconMeta(srv || { id: sid }).svg;
      });
    });

    hostEl.querySelectorAll('[data-mcp-srv-pick-icon]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.getAttribute('data-mcp-srv-pick-icon') || '';
        if (!sid) return;
        const srv = (mcpData?.mcpServers || []).find((s) => s.id === sid);
        openMcpIconPickerModal({
          serverId: sid,
          serverName: srv?.name || sid,
          currentIcon: srv?.iconUrl || '',
          onSelect: (picked) => handleUpdateMcpServerIcon(sid, picked),
        });
      });
    });

    hostEl.querySelectorAll('[data-mcp-srv-remove-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.getAttribute('data-mcp-srv-remove-role') || '';
        const rid = btn.getAttribute('data-role-id') || '';
        if (sid && rid) handleRemoveRoleFromMcpServer(sid, rid);
      });
    });

    hostEl.querySelectorAll('[data-mcp-srv-add-role-trigger]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const sid = btn.getAttribute('data-mcp-srv-add-role-trigger') || '';
        if (sid) openMcpAddRolePopover(btn, sid);
      });
    });

    hostEl.querySelectorAll('[data-mcp-srv-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.getAttribute('data-mcp-srv-edit') || '';
        const srv = (mcpData?.mcpServers || []).find((s) => s.id === sid);
        if (srv) openMcpServerEditorDrawer(srv);
      });
    });

    hostEl.querySelectorAll('[data-mcp-srv-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.getAttribute('data-mcp-srv-delete') || '';
        const srv = (mcpData?.mcpServers || []).find((s) => s.id === sid);
        if (srv) handleDeleteCustomMcpServer(srv);
      });
    });

    // Usage & Quota tab events
    hostEl.querySelectorAll('[data-usage-days]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = Number(btn.getAttribute('data-usage-days') || 7);
        if (d !== usageDays) fetchUsage({ days: d });
      });
    });

    hostEl.querySelectorAll('[data-usage-family]').forEach((btn) => {
      btn.addEventListener('click', () => {
        usageFamilyFilter = btn.getAttribute('data-usage-family') || 'all';
        render();
      });
    });

    hostEl.querySelectorAll('[data-trend-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        usageTrendMode = btn.getAttribute('data-trend-mode') || 'combo';
        render();
      });
    });

    // Interactive Trend Chart Hover Focus & Floating Glass Tooltip (delegated)
    const trendStage = hostEl.querySelector('#acTrendStage');
    const trendSvg = hostEl.querySelector('#acTrendSvg');
    const trendTip = hostEl.querySelector('#acTrendTooltip');
    const dailyRows = Array.isArray(usageData?.gatewayUsage?.daily) ? usageData.gatewayUsage.daily : [];
    if (trendStage && trendSvg && trendTip && dailyRows.length) {
      const clearTrendFocus = () => {
        trendSvg.classList.remove('is-focusing');
        trendSvg.querySelectorAll('.ac-day-group.is-active').forEach((g) => g.classList.remove('is-active'));
        trendTip.classList.remove('visible');
      };
      trendStage.addEventListener('pointermove', (e) => {
        const grp = e.target?.closest?.('[data-day-idx]');
        if (!grp) return;
        const idx = Number(grp.getAttribute('data-day-idx'));
        const row = dailyRows[idx];
        if (!row) return;
        trendSvg.classList.add('is-focusing');
        trendSvg.querySelectorAll('.ac-day-group.is-active').forEach((g) => {
          if (g !== grp) g.classList.remove('is-active');
        });
        grp.classList.add('is-active');

        const stageRect = trendStage.getBoundingClientRect();
        const relX = Math.max(110, Math.min(stageRect.width - 110, e.clientX - stageRect.left));
        trendTip.style.left = `${relX}px`;
        trendTip.innerHTML = `
          <div style="font-weight:700;color:var(--text-primary);margin-bottom:2px;" class="mono">${esc(row.date || '')}</div>
          <div class="ac-chart-tt-row"><span>总 Token</span><strong>${esc(fmtCompactInt(row.totalTokens || 0))}</strong></div>
          <div class="ac-chart-tt-row"><span>输入 / 输出</span><strong>${esc(fmtTokens(row.inputTokens || 0))} / ${esc(fmtTokens(row.outputTokens || 0))}</strong></div>
          <div class="ac-chart-tt-row"><span>缓存读取</span><strong>${esc(fmtTokens(row.cacheReadTokens || 0))} (${esc(fmtHitRate(row.cacheHitRate))})</strong></div>
          <div class="ac-chart-tt-row"><span>请求数</span><strong>${esc(fmtCompactInt(row.requests || 0))} 次</strong></div>
        `;
        trendTip.classList.add('visible');
      });
      trendStage.addEventListener('pointerleave', clearTrendFocus);
    }

    // Interactive Role Donut Hover Highlight (delegated)
    const donutCard = hostEl.querySelector('#acRoleDonutCard');
    const donutSvg = hostEl.querySelector('#acRoleDonutSvg');
    if (donutCard && donutSvg) {
      const centerBox = donutCard.querySelector('.ac-donut-center');
      const valEl = donutCard.querySelector('#acDonutCenterVal');
      const nameEl = donutCard.querySelector('#acDonutCenterName');
      const subEl = donutCard.querySelector('#acDonutCenterSub');
      const resetDonut = () => {
        donutSvg.classList.remove('is-focusing');
        donutCard.querySelectorAll('[data-role-idx].is-active').forEach((el) => el.classList.remove('is-active'));
        if (centerBox && valEl && nameEl && subEl) {
          valEl.textContent = centerBox.getAttribute('data-default-val') || '';
          nameEl.textContent = centerBox.getAttribute('data-default-name') || '';
          subEl.textContent = centerBox.getAttribute('data-default-sub') || '';
        }
      };
      donutCard.addEventListener('pointerover', (e) => {
        const hit = e.target?.closest?.('[data-role-idx]');
        if (!hit) return;
        const idx = hit.getAttribute('data-role-idx');
        const rowEl = donutCard.querySelector(`.ac-role-usage-row[data-role-idx="${CSS.escape(idx)}"]`);
        donutSvg.classList.add('is-focusing');
        donutCard.querySelectorAll('[data-role-idx]').forEach((el) => {
          el.classList.toggle('is-active', el.getAttribute('data-role-idx') === idx);
        });
        if (rowEl && valEl && nameEl && subEl) {
          valEl.textContent = rowEl.getAttribute('data-role-pct') || '';
          nameEl.textContent = rowEl.getAttribute('data-role-name') || '';
          subEl.textContent = `~${rowEl.getAttribute('data-role-tok') || '0'} tok`;
        }
      });
      donutCard.addEventListener('pointerleave', resetDonut);
    }

    // Gateway Bidirectional Model Management Events
    hostEl.querySelector('#acBtnSyncGwModels')?.addEventListener('click', () => handleSyncGatewayModels({ showToast: true }));
    hostEl.querySelector('#acBtnInlineSaveGwKey')?.addEventListener('click', handleInlineSaveGatewayKey);

    hostEl.querySelector('#acBtnToggleAddGwModel')?.addEventListener('click', () => {
      if (gwFormMode === 'add') {
        resetGwForm();
      } else {
        resetGwForm();
        gwFormMode = 'add';
      }
      render();
    });

    hostEl.querySelector('#acBtnGwFormCancel')?.addEventListener('click', () => {
      resetGwForm();
      render();
    });
    hostEl.querySelector('#acBtnGwFormCancel2')?.addEventListener('click', () => {
      resetGwForm();
      render();
    });

    hostEl.querySelector('#acBtnGwAdvToggle')?.addEventListener('click', () => {
      syncGwDraftFromDom();
      gwFormAdvancedTouched = true;
      gwFormAdvancedOpen = !gwFormAdvancedOpen;
      render();
    });

    const gwFormEl = hostEl.querySelector('#acGwModelForm');
    if (gwFormEl) {
      const gwFieldBindings = [
        ['modelName', '#acGwModelName', false],
        ['providerModel', '#acGwProviderModel', false],
        ['apiBase', '#acGwApiBase', false],
        ['apiKey', '#acGwApiKey', false],
        ['customLlmProvider', '#acGwCustomProvider', true],
        ['rpm', '#acGwRpm', true],
        ['tpm', '#acGwTpm', true],
        ['timeout', '#acGwTimeout', true],
        ['baseModel', '#acGwBaseModel', true],
      ];
      for (const [draftKey, selector, isAdv] of gwFieldBindings) {
        const inputEl = gwFormEl.querySelector(selector);
        if (!inputEl) continue;
        const onFieldUpdate = (e) => {
          gwFormDraft[draftKey] = e.target.value;
          if (isAdv) gwFormAdvancedTouched = true;
        };
        inputEl.addEventListener('input', onFieldUpdate);
        inputEl.addEventListener('change', onFieldUpdate);
      }
    }

    hostEl.querySelectorAll('[data-gw-tpl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tplId = btn.getAttribute('data-gw-tpl');
        const tpl = GW_MODEL_TEMPLATES.find((t) => t.id === tplId);
        if (!tpl) return;
        gwFormDraft = {
          ...gwFormDraft,
          modelName: tpl.modelName,
          providerModel: tpl.providerModel,
          apiBase: tpl.apiBase,
          customLlmProvider: tpl.customLlmProvider,
        };
        render();
      });
    });

    hostEl.querySelector('#acGwModelForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      handleSubmitGwModelForm();
    });

    hostEl.querySelectorAll('[data-gw-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-gw-edit');
        const gm = (usageData?.gatewayModels?.models || []).find((x) => x.id === id);
        if (!gm) return;
        gwFormMode = 'edit';
        gwFormEditingId = gm.id;
        gwFormAdvancedOpen = Boolean(gm.customLlmProvider || gm.rpm || gm.tpm || gm.timeout || gm.baseModel);
        gwFormAdvancedTouched = false;
        gwFormDraft = {
          modelName: gm.modelName || '',
          providerModel: gm.providerModel || '',
          apiBase: gm.apiBase || '',
          apiKey: '',
          customLlmProvider: gm.customLlmProvider || '',
          rpm: gm.rpm != null ? String(gm.rpm) : '',
          tpm: gm.tpm != null ? String(gm.tpm) : '',
          timeout: gm.timeout != null ? String(gm.timeout) : '',
          baseModel: gm.baseModel || '',
        };
        render();
      });
    });

    hostEl.querySelectorAll('[data-gw-clone]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-gw-clone');
        const gm = (usageData?.gatewayModels?.models || []).find((x) => x.id === id);
        if (!gm) return;
        gwFormMode = 'add';
        gwFormEditingId = '';
        gwFormAdvancedOpen = Boolean(gm.customLlmProvider || gm.rpm || gm.tpm || gm.timeout || gm.baseModel);
        gwFormAdvancedTouched = gwFormAdvancedOpen;
        gwFormDraft = {
          modelName: `${gm.modelName}-copy`,
          providerModel: gm.providerModel || '',
          apiBase: gm.apiBase || '',
          apiKey: '',
          customLlmProvider: gm.customLlmProvider || '',
          rpm: gm.rpm != null ? String(gm.rpm) : '',
          tpm: gm.tpm != null ? String(gm.tpm) : '',
          timeout: gm.timeout != null ? String(gm.timeout) : '',
          baseModel: gm.baseModel || '',
        };
        render();
      });
    });

    hostEl.querySelectorAll('[data-gw-block]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-gw-block');
        const nextBlocked = btn.getAttribute('data-gw-next-blocked') === '1';
        handleToggleGwModelBlock(id, nextBlocked);
      });
    });

    hostEl.querySelectorAll('[data-gw-delete-ask]').forEach((btn) => {
      btn.addEventListener('click', () => {
        gwConfirmDeleteId = btn.getAttribute('data-gw-delete-ask') || '';
        render();
      });
    });

    hostEl.querySelectorAll('[data-gw-delete-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        gwConfirmDeleteId = '';
        render();
      });
    });

    hostEl.querySelectorAll('[data-gw-delete-confirm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleDeleteGwModel(btn.getAttribute('data-gw-delete-confirm'));
      });
    });

    hostEl.querySelector('#acBtnUsageRefresh')?.addEventListener('click', () => fetchUsage({ days: usageDays }));
    hostEl.querySelector('#acBtnProbeGateway')?.addEventListener('click', handleProbeGateway);
    hostEl.querySelector('#acBtnRefreshGeminiQuota')?.addEventListener('click', handleRefreshGeminiQuota);

    hostEl.querySelector('#acDefaultModelSelect')?.addEventListener('change', (ev) => {
      const m = String(ev.target?.value || '').trim();
      if (m) handleSetModelBinding({ model: m });
    });

    hostEl.querySelectorAll('[data-set-default-model]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const model = btn.getAttribute('data-set-default-model');
        if (model) handleSetModelBinding({ model });
      });
    });

    hostEl.querySelector('#acBtnToggleHideDisabled')?.addEventListener('click', () => {
      hideDisabledModels = !hideDisabledModels;
      render({ preserveFocus: true });
    });

    hostEl.querySelectorAll('[data-router-preset]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const presetId = btn.getAttribute('data-router-preset') || '';
        if (!presetId || presetId === getEffectiveRoutingPreset() || routingPresetBusy) return;
        await handleSwitchAutoRoutingPreset(presetId, { refreshUsage: true });
      });
    });

    hostEl.querySelectorAll('[data-toggle-model-enabled]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.getAttribute('data-toggle-model-enabled') || '';
        const modelIds = raw.split(',').map((s) => s.trim()).filter(Boolean);
        const label = btn.getAttribute('data-toggle-model-label') || '';
        const nextEn = btn.getAttribute('data-next-enabled') === '1';
        if (modelIds.length > 1) {
          handleToggleModelEnabled({ modelIds, enabled: nextEn, label });
        } else if (modelIds.length === 1) {
          handleToggleModelEnabled({ modelId: modelIds[0], enabled: nextEn, label });
        }
      });
    });

    hostEl.querySelectorAll('[data-toggle-provider-models]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.getAttribute('data-toggle-provider-models') || '';
        const modelIds = raw.split(',').map((s) => s.trim()).filter(Boolean);
        const nextEn = btn.getAttribute('data-provider-enabled') === '1';
        const label = btn.getAttribute('data-provider-label') || '';
        if (modelIds.length) {
          handleToggleModelEnabled({ modelIds, enabled: nextEn, label: label ? `${label} (${modelIds.length})` : '' });
        }
      });
    });

    hostEl.querySelectorAll('[data-open-role-assign]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const modelId = btn.getAttribute('data-open-role-assign') || '';
        if (modelId) openRoleAssignPopover(btn, modelId);
      });
    });

    hostEl.querySelectorAll('[data-bind-role-model]').forEach((sel) => {
      sel.addEventListener('change', (e) => {
        const roleId = e.target.value;
        const model = sel.getAttribute('data-bind-role-model');
        if (roleId && model) {
          handleSetModelBinding({ model, roleId });
        }
      });
    });

    hostEl.querySelectorAll('[data-resume-quota]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tid = btn.getAttribute('data-resume-quota');
        if (tid) handleResumeQuotaTask(tid);
      });
    });

    hostEl.querySelector('#acBtnNewRoom')?.addEventListener('click', openCreateRoomModal);
    hostEl.querySelector('#acBtnNewRole')?.addEventListener('click', openCreateRoleModal);
    hostEl.querySelector('#acBtnStudioAddRole')?.addEventListener('click', openCreateRoleModal);

    // Channel header inline rename, pin & archive bindings
    const startHeaderChannelRename = () => {
      const rm = activeRoom();
      if (!rm || isAssistantRoom(rm)) return;
      editingHeaderRoomId = rm.id;
      editingHeaderDraftName = rm.name || '';
      render({ preserveFocus: false });
      const inp = hostEl.querySelector('#acChannelTitleInput');
      if (inp) {
        inp.focus();
        inp.select();
      }
    };

    hostEl.querySelector('#acChannelTitleText')?.addEventListener('click', startHeaderChannelRename);
    hostEl.querySelector('#acBtnRenameChannel')?.addEventListener('click', startHeaderChannelRename);

    const headerTitleInput = hostEl.querySelector('#acChannelTitleInput');
    if (headerTitleInput) {
      let headerCommitted = false;
      const commitHeaderRename = () => {
        if (headerCommitted) return;
        headerCommitted = true;
        const rm = activeRoom();
        const nextName = headerTitleInput.value.trim();
        if (!rm || !nextName || nextName === rm.name) {
          editingHeaderRoomId = '';
          editingHeaderDraftName = '';
          render({ preserveFocus: false });
          return;
        }
        handlePatchRoom(rm.id, { name: nextName }, `已将频道重命名为 #${nextName}`);
      };
      headerTitleInput.addEventListener('input', (e) => {
        editingHeaderDraftName = e.target.value;
      });
      headerTitleInput.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          commitHeaderRename();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          headerCommitted = true;
          editingHeaderRoomId = '';
          editingHeaderDraftName = '';
          render({ preserveFocus: false });
        }
      });
      headerTitleInput.addEventListener('blur', () => {
        commitHeaderRename();
      });
    }

    hostEl.querySelector('#acBtnPinChannel')?.addEventListener('click', () => {
      const rm = activeRoom();
      if (!rm || isAssistantRoom(rm)) return;
      const nextPinned = !rm.pinned;
      handlePatchRoom(
        rm.id,
        { pinned: nextPinned },
        nextPinned ? `已置顶频道 #${rm.name}` : `已取消置顶 #${rm.name}`
      );
    });

    hostEl.querySelector('#acBtnArchiveChannel')?.addEventListener('click', () => {
      const rm = activeRoom();
      if (!rm || isAssistantRoom(rm)) return;
      const nextArchived = !rm.archived;
      handlePatchRoom(
        rm.id,
        { archived: nextArchived },
        nextArchived ? `已归档频道 #${rm.name}` : `已恢复频道 #${rm.name}`
      );
    });

    hostEl.querySelector('#acBtnDisbandRoom')?.addEventListener('click', () => {
      const rm = activeRoom();
      if (!rm || isAssistantRoom(rm)) return;
      openDisbandCurrentRoomModal(rm);
    });

    // Spawned channel card interactions (inline rename + jump into #channel)
    hostEl.querySelectorAll('[data-enter-spawn-channel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.getAttribute('data-enter-spawn-channel') || '';
        if (targetId) {
          selectChannelInPlace(targetId);
        }
      });
    });

    const openSpawnCardRename = (cardKey, curName) => {
      if (!cardKey) return;
      editingSpawnCardKey = cardKey;
      editingSpawnDraftName = curName || '';
      render({ preserveFocus: false });
      const inp = hostEl.querySelector(`[data-spawn-card-key="${CSS.escape(cardKey)}"][data-spawn-rename-input]`);
      if (inp) {
        inp.focus();
        inp.select();
      }
    };

    hostEl.querySelectorAll('[data-spawn-rename-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openSpawnCardRename(
          btn.getAttribute('data-spawn-card-key') || '',
          btn.getAttribute('data-spawn-cur-name') || ''
        );
      });
    });

    hostEl.querySelectorAll('[data-spawn-title-dbl]').forEach((el) => {
      el.addEventListener('dblclick', () => {
        openSpawnCardRename(
          el.getAttribute('data-spawn-card-key') || '',
          el.getAttribute('data-spawn-cur-name') || ''
        );
      });
    });

    hostEl.querySelectorAll('[data-spawn-rename-input]').forEach((inp) => {
      let cardCommitted = false;
      const roomId = inp.getAttribute('data-spawn-rename-input') || '';
      const commitCardRename = () => {
        if (cardCommitted) return;
        cardCommitted = true;
        const nextName = inp.value.trim();
        const curRoom = rooms.find((r) => r.id === roomId);
        if (!roomId || !nextName || (curRoom && curRoom.name === nextName)) {
          editingSpawnCardKey = '';
          editingSpawnDraftName = '';
          render({ preserveFocus: false });
          return;
        }
        handlePatchRoom(roomId, { name: nextName }, `已将协同频道改名为 #${nextName}`);
      };
      inp.addEventListener('input', (e) => {
        editingSpawnDraftName = e.target.value;
      });
      inp.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          commitCardRename();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cardCommitted = true;
          editingSpawnCardKey = '';
          editingSpawnDraftName = '';
          render({ preserveFocus: false });
        }
      });
      inp.addEventListener('blur', () => {
        commitCardRename();
      });
    });

    hostEl.querySelector('#acBtnToggleRight')?.addEventListener('click', () => {
      inspectorCollapsed = !inspectorCollapsed;
      const wb = hostEl.querySelector('.ac-workbench');
      const rightPane = hostEl.querySelector('.ac-pane-right');
      const toggleBtn = hostEl.querySelector('#acBtnToggleRight');
      if (wb) {
        wb.classList.toggle('inspector-collapsed', inspectorCollapsed);
        wb.classList.toggle('is-right-collapsed', inspectorCollapsed);
      }
      if (rightPane) {
        rightPane.setAttribute('aria-hidden', inspectorCollapsed ? 'true' : 'false');
      }
      if (toggleBtn) {
        toggleBtn.classList.toggle('is-collapsed', inspectorCollapsed);
        const lbl = inspectorCollapsed ? '展开右侧栏' : '折叠右侧栏';
        toggleBtn.setAttribute('title', lbl);
        toggleBtn.setAttribute('aria-label', lbl);
      }
    });

    hostEl.querySelectorAll('[data-inspect-role-ctx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-inspect-role-ctx') || '';
        const wasCollapsed = inspectorCollapsed;
        inspectRoleId = '';
        rightTab = 'context';
        highlightedCtxRoleId = rid;
        updateRightInspectorInPlace({ animate: !wasCollapsed, scrollRoleCtxId: rid });
        if (wasCollapsed) {
          requestAnimationFrame(() => {
            inspectorCollapsed = false;
            const wb = hostEl.querySelector('.ac-workbench');
            const rightPane = hostEl.querySelector('.ac-pane-right');
            const toggleBtn = hostEl.querySelector('#acBtnToggleRight');
            if (wb) {
              wb.classList.remove('inspector-collapsed', 'is-right-collapsed');
            }
            if (rightPane) rightPane.setAttribute('aria-hidden', 'false');
            if (toggleBtn) {
              toggleBtn.classList.remove('is-collapsed');
              toggleBtn.setAttribute('title', '折叠右侧栏');
              toggleBtn.setAttribute('aria-label', '折叠右侧栏');
            }
          });
        }
      });
    });

    hostEl.querySelectorAll('[data-remove-room-role]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const rid = btn.getAttribute('data-remove-room-role') || '';
        if (rid) handleToggleRoomMember(rid, 'remove');
      });
    });

    hostEl.querySelectorAll('[data-add-room-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-add-room-role') || '';
        if (rid) handleToggleRoomMember(rid, 'add');
      });
    });

    hostEl.querySelectorAll('[data-right-tab], [data-rt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const requestedRt = btn.getAttribute('data-right-tab') || btn.getAttribute('data-rt') || 'tasks';
        const allowedTabs = getAllowedRightTabsForRoom(activeRoom());
        const nextRt = allowedTabs.includes(requestedRt) ? requestedRt : allowedTabs[0] || 'tasks';
        if (nextRt !== 'members') {
          inspectRoleId = '';
        }
        const changedTab = nextRt !== rightTab;
        rightTab = nextRt;
        if (rightTab === 'artifacts' && activeRoomId) {
          fetchRoomArtifacts(activeRoomId);
        }
        updateRightInspectorInPlace({ animate: changedTab });
      });
    });

    syncBrainPaneMount(hostEl);

    // Real persistent TodoList CRUD events
    const todoQuickInp = hostEl.querySelector('#acTodoQuickInput');
    if (todoQuickInp) {
      todoQuickInp.addEventListener('input', (e) => {
        todoQuickDraft = e.target.value;
      });
      todoQuickInp.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229 || isImeComposing) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          handleAddTodo(todoQuickInp.value);
        }
      });
    }

    hostEl.querySelectorAll('[data-toggle-todo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tid = btn.getAttribute('data-toggle-todo') || '';
        const nextSt = btn.getAttribute('data-next-status') || 'done';
        if (tid) handleToggleTodo(tid, nextSt);
      });
    });

    hostEl.querySelectorAll('[data-del-todo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tid = btn.getAttribute('data-del-todo') || '';
        if (tid) handleDeleteTodo(tid);
      });
    });

    hostEl.querySelector('#acBtnOpenArtifactsHub')?.addEventListener('click', () => {
      ctx?.navigate?.('agent-artifacts');
    });

    hostEl.querySelectorAll('[data-open-art-hub-item]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const artId = btn.getAttribute('data-open-art-hub-item') || '';
        ctx?.navigate?.('agent-artifacts', artId ? { artifactId: artId } : undefined);
      });
    });

    hostEl.querySelectorAll('[data-jump-art-msg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const msgId = btn.getAttribute('data-jump-art-msg') || '';
        if (msgId) flashMessageInDom(msgId, { useJumpHighlight: true });
      });
    });

    hostEl.querySelectorAll('[data-chat-lightbox-url]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const url = btn.getAttribute('data-chat-lightbox-url') || '';
        const title = btn.getAttribute('data-chat-lightbox-title') || '图片预览';
        if (url) openChatLightbox(url, title);
      });
    });

    hostEl.querySelectorAll('[data-cite-artifact-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-cite-artifact-id') || '';
        const label = btn.getAttribute('data-cite-artifact-label') || '📎 附件';
        const category = btn.getAttribute('data-cite-artifact-category') || 'file';
        if (!id) return;
        insertAttachmentChipInComposer({ id, label, category });
        toast(`已引用 ${label}`, 'info');
      });
    });

    hostEl.querySelectorAll('[data-open-role-detail]').forEach((card) => {
      const openDetail = () => {
        const rid = card.getAttribute('data-open-role-detail') || '';
        if (!rid || !getAllowedRightTabsForRoom(activeRoom()).includes('members')) return;
        inspectRoleId = rid;
        rightTab = 'members';
        updateRightInspectorInPlace({ animate: true });
      };
      card.addEventListener('click', openDetail);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openDetail();
        }
      });
    });

    hostEl.querySelector('#acBtnRightRoleBack')?.addEventListener('click', () => {
      inspectRoleId = '';
      updateRightInspectorInPlace({ animate: true });
    });

    hostEl.querySelectorAll('[data-goto-role-settings]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-goto-role-settings') || '';
        if (!rid) return;
        ctx?.navigate?.('agent-settings', {
          section: 'roles',
          focusRoleId: rid,
          returnRoomId: activeRoomId || ASSISTANT_ROOM_ID,
        });
      });
    });

    hostEl.querySelectorAll('[data-open-studio-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-open-studio-role') || '';
        if (!rid) return;
        focusedRoleId = rid;
        roleDetailDraft = null;
        roleDetailAvatarGroup = '全部';
        render({ preserveFocus: false });
        hostEl.querySelector('#acRoleDetailPage')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });

    hostEl.querySelector('#acBtnRoleBackChannel')?.addEventListener('click', () => {
      if (returnRoomId && typeof ctx?.navigate === 'function') {
        const targetRoom = returnRoomId;
        focusedRoleId = '';
        returnRoomId = '';
        roleDetailDraft = null;
        ctx.navigate('agent-chat', { roomId: targetRoom });
        return;
      }
      focusedRoleId = '';
      roleDetailDraft = null;
      render({ preserveFocus: false });
    });

    hostEl.querySelector('#acBtnSaveRoleDetail')?.addEventListener('click', handleSaveRoleDetail);

    hostEl.querySelectorAll('[data-rd-avatar-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncRoleDetailDraftFromDom();
        roleDetailAvatarGroup = btn.getAttribute('data-rd-avatar-group') || '全部';
        render({ preserveFocus: false });
      });
    });

    hostEl.querySelectorAll('[data-rd-pick-avatar]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncRoleDetailDraftFromDom();
        const nextAv = btn.getAttribute('data-rd-pick-avatar') || '';
        if (roleDetailDraft && nextAv) {
          roleDetailDraft.avatar = nextAv;
          render({ preserveFocus: false });
        }
      });
    });

    hostEl.querySelectorAll('[data-rd-jump-room]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-rd-jump-room') || '';
        if (rid && typeof ctx?.navigate === 'function') {
          ctx.navigate('agent-chat', { roomId: rid });
        }
      });
    });

    hostEl.querySelector('#acBtnCtxPop')?.addEventListener('click', (e) => {
      e.stopPropagation();
      ctxPopoverOpen = !ctxPopoverOpen;
      hostEl.querySelector('#acCtxPopover')?.classList.toggle('open', ctxPopoverOpen);
    });

    hostEl.querySelectorAll('[data-toggle-trace]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-toggle-trace');
        const willOpen = !openTraceIds.has(id);
        if (willOpen) openTraceIds.add(id);
        else openTraceIds.delete(id);
        btn.closest('.ac-steps-wrap, .ac-trace-card')?.classList.toggle('open', willOpen);
        const arrow = btn.querySelector('.ac-steps-arrow');
        if (arrow) arrow.textContent = willOpen ? '▾' : '▸';
      });
    });

    hostEl.querySelectorAll('[data-undo-divider]').forEach((btn) => {
      btn.addEventListener('click', () => handleUndoDivider(btn.getAttribute('data-undo-divider')));
    });

    hostEl.querySelectorAll('[data-open-model-picker]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const rid = btn.getAttribute('data-open-model-picker') || '';
        if (rid) openModelPickerPopover(btn, rid);
      });
    });

    bindQuoteBarEvents(hostEl.querySelector('#acQuoteSlot'));
    bindComposerAttachTrayEvents(hostEl.querySelector('#acComposerAttachSlot'));

    hostEl.querySelectorAll('[data-reply-msg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        addReplyQuoteInPlace({
          id: btn.getAttribute('data-reply-msg'),
          sender: btn.getAttribute('data-reply-sender'),
          excerpt: btn.getAttribute('data-reply-excerpt'),
          time: btn.getAttribute('data-reply-time'),
          roleId: btn.getAttribute('data-reply-role'),
        });
      });
    });

    hostEl.querySelectorAll('[data-expand-history]').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleExpandRoomHistory(btn.getAttribute('data-expand-history') || 'step');
      });
    });

    hostEl.querySelectorAll('[data-toggle-long-msg]').forEach((btn) => {
      if (btn.dataset.longToggleBound) return;
      btn.dataset.longToggleBound = '1';
      btn.addEventListener('click', () => {
        toggleLongMessageInPlace(btn.getAttribute('data-toggle-long-msg') || '', btn);
      });
    });

    hostEl.querySelectorAll('[data-jump-msg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        flashMessageInDom(btn.getAttribute('data-jump-msg'));
      });
    });

    hostEl.querySelectorAll('[data-insert-at]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        insertAtText(btn.getAttribute('data-insert-at'));
      });
    });

    hostEl.querySelectorAll('[data-studio-at]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const handle = btn.getAttribute('data-studio-at') || '';
        if (pageMode !== 'chat' && typeof ctx?.navigate === 'function') {
          ctx.navigate('agent-chat', { draftAt: handle });
        } else {
          insertAtText(handle);
        }
      });
    });

    hostEl.querySelectorAll('[data-toggle-segment]').forEach((btn) => {
      if (btn.dataset.segBound) return;
      btn.dataset.segBound = '1';
      btn.addEventListener('click', () => {
        const divId = btn.getAttribute('data-toggle-segment') || '';
        if (divId) toggleArchivedSegmentInPlace(divId);
      });
    });

    hostEl.querySelector('#acBtnOpenHistorySearch')?.addEventListener('click', () => {
      openHistorySearchModal();
    });

    hostEl.querySelector('#acBtnSessionSwitch')?.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSessionPopover();
    });

    hostEl.querySelectorAll('.ac-stage-head-actions [data-new-session]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleCreateNewSession({});
      });
    });

    hostEl.querySelector('#acBtnArchiveSession')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const rm = activeRoom();
      if (!rm) return;
      handleArchiveSession(rm.id, !rm.archived);
    });

    hostEl.querySelector('#acBtnRestoreArchivedRoom')?.addEventListener('click', () => {
      const rm = activeRoom();
      if (!rm) return;
      handleArchiveSession(rm.id, false);
    });

    const toggleSessionRail = () => {
      sessionRailCollapsed = !sessionRailCollapsed;
      try {
        localStorage.setItem('kuro_session_rail_collapsed', sessionRailCollapsed ? '1' : '0');
      } catch {
        // ignore
      }
      const wb = hostEl.querySelector('.ac-workbench');
      const rail = hostEl.querySelector('#acSessionRail');
      const btn = hostEl.querySelector('#acBtnToggleSessionRail');
      if (wb) wb.classList.toggle('is-session-rail-collapsed', sessionRailCollapsed);
      if (rail) {
        rail.classList.toggle('is-collapsed', sessionRailCollapsed);
        rail.setAttribute('aria-hidden', String(sessionRailCollapsed));
      }
      if (btn) {
        btn.classList.toggle('is-collapsed', sessionRailCollapsed);
        btn.classList.toggle('is-open', !sessionRailCollapsed);
        btn.title = sessionRailCollapsed ? '展开左侧会话列表' : '收起左侧会话列表';
      }
    };
    hostEl.querySelector('#acBtnToggleSessionRail')?.addEventListener('click', toggleSessionRail);
    hostEl.querySelector('#acBtnCollapseSessionRail')?.addEventListener('click', toggleSessionRail);
    hostEl.querySelector('#acBtnRailNewSession')?.addEventListener('click', (e) => {
      e.stopPropagation();
      handleCreateNewSession({});
    });

    const sessionRailBodyEl = hostEl.querySelector('#acSessionRailBody');
    if (sessionRailBodyEl) {
      bindSessionPopoverEvents(sessionRailBodyEl);
      const curGroupId = getRoomSessionGroupId(getEffectiveParentRoom(activeRoom()) || activeRoom());
      if (curGroupId && sessionPopData.groupId !== curGroupId && !sessionPopLoading) {
        fetchSessionsForCurrentGroup({ silent: true });
      }
    }

    bindSubagentBreadcrumbEvents(hostEl.querySelector('#acSubagentBreadcrumbSlot'));
    bindSubagentDelegationEvents(hostEl.querySelector('#acStream'));

    hostEl.querySelector('#acBtnDispatchSubagent')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openSubagentDispatchModal();
    });

    hostEl.querySelector('#acBtnConvertAcpNative')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const btn = e.currentTarget;
      const subId = btn?.getAttribute?.('data-convert-subagent') || activeRoomId;
      if (subId) handleConvertAcpToNative(subId);
    });

    if (sessionPopOpen) {
      bindSessionPopoverEvents(hostEl.querySelector('#acSessionPop'));
    }

    hostEl.querySelector('#acBtnBtw')?.addEventListener('click', () => {
      if (btwOpen) closeBtwWidget();
      else openBtwWidget();
    });
    bindBtwWidgetEvents();

    hostEl.querySelectorAll('[data-pick-mention]').forEach((btn) => {
      btn.addEventListener('click', () => applyMentionChoice(btn.getAttribute('data-pick-mention')));
    });

    bindSkillPopEvents(hostEl.querySelector('#acSkillPop'));

    hostEl.querySelectorAll('[data-start-dm-role]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const rid = btn.getAttribute('data-start-dm-role') || '';
        if (rid) handleStartDm(rid);
      });
    });

    hostEl.querySelector('#acBtnGoCtxTab')?.addEventListener('click', (e) => {
      e.stopPropagation();
      inspectRoleId = '';
      rightTab = 'context';
      updateRightInspectorInPlace({ animate: true });
    });

    hostEl.querySelector('#acBtnCompactAllCtx')?.addEventListener('click', () => {
      handleCompactContext('');
    });

    hostEl.querySelectorAll('[data-compact-role-ctx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.getAttribute('data-compact-role-ctx') || '';
        if (rid) handleCompactContext(rid);
      });
    });

    hostEl.querySelectorAll('[data-approve-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const msgId = btn.getAttribute('data-approve-btn');
        const decision = btn.getAttribute('data-decision');
        const digest = btn.getAttribute('data-approve-digest') || '';
        const sel = hostEl.querySelector(`[data-approve-scope="${CSS.escape(msgId)}"]`);
        handleApprove(msgId, decision, sel?.value || 'once', digest);
      });
    });

    hostEl.querySelectorAll('[data-cancel-msg]').forEach((btn) => {
      btn.addEventListener('click', () => handleCancelSubagent(btn.getAttribute('data-cancel-msg')));
    });

    hostEl.querySelectorAll('[data-retry-msg]').forEach((btn) => {
      if (btn.dataset.retryBound) return;
      btn.dataset.retryBound = '1';
      btn.addEventListener('click', () => handleRetryMessage(btn.getAttribute('data-retry-msg'), btn));
    });

    hostEl.querySelectorAll('[data-fork-msg]').forEach((btn) => {
      if (btn.dataset.forkBound) return;
      btn.dataset.forkBound = '1';
      btn.addEventListener('click', () => handleForkMessage(btn.getAttribute('data-fork-msg'), btn));
    });

    hostEl.querySelectorAll('[data-edit-user-msg]').forEach((btn) => {
      if (btn.dataset.editMsgBound) return;
      btn.dataset.editMsgBound = '1';
      btn.addEventListener('click', () => handleEditUserMessage(btn.getAttribute('data-edit-user-msg') || ''));
    });

    hostEl.querySelectorAll('[data-ac-copy]').forEach((btn) => {
      if (btn.dataset.copyBound) return;
      btn.dataset.copyBound = '1';
      btn.addEventListener('click', () => {
        const msg = btn.getAttribute('data-ac-copy-msg') || '已复制到剪贴板';
        copyTextSafe(btn.getAttribute('data-ac-copy') || '', msg);
        flashCopyIconFeedback(btn);
      });
    });
    hydrateHtmlPreviewCards(hostEl);

    hostEl.querySelectorAll('[data-export-art]').forEach((btn) => {
      btn.addEventListener('click', () => handleExportNote(btn.getAttribute('data-export-art')));
    });

    hostEl.querySelectorAll('[data-go-notes]').forEach((btn) => {
      btn.addEventListener('click', () => ctx?.navigate?.('notes'));
    });

    hostEl.querySelectorAll('[data-go-ai-config]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetView = btn.getAttribute('data-go-ai-config') || 'agent-settings';
        ctx?.navigate?.(targetView, targetView === 'agent-settings' ? { section: 'dsh' } : null);
      });
    });

    hostEl.querySelectorAll('[data-panel-nav-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetView = btn.getAttribute('data-panel-nav-view') || 'home';
        ctx?.navigate?.(targetView);
      });
    });

    const acStreamEl = hostEl.querySelector('#acStream');
    if (acStreamEl) {
      if (!acStreamEl.dataset.segScrollBound) {
        acStreamEl.dataset.segScrollBound = '1';
        let prevScrollTop = acStreamEl.scrollTop;
        let touchStartY = 0;
        acStreamEl.addEventListener(
          'scroll',
          () => {
            const curTop = acStreamEl.scrollTop;
            // User scrolled up from below and hit the top edge -> reveal 1 older collapsed segment
            if (prevScrollTop > 18 && curTop <= 6) {
              revealNextOlderSegmentInPlace();
            }
            prevScrollTop = curTop;
          },
          { passive: true }
        );
        acStreamEl.addEventListener(
          'wheel',
          (e) => {
            if (e.deltaY < -8 && acStreamEl.scrollTop <= 8) {
              revealNextOlderSegmentInPlace();
            }
          },
          { passive: true }
        );
        acStreamEl.addEventListener(
          'touchstart',
          (e) => {
            touchStartY = e.touches?.[0]?.clientY || 0;
          },
          { passive: true }
        );
        acStreamEl.addEventListener(
          'touchend',
          (e) => {
            const endY = e.changedTouches?.[0]?.clientY || 0;
            if (acStreamEl.scrollTop <= 8 && endY - touchStartY > 42) {
              revealNextOlderSegmentInPlace();
            }
          },
          { passive: true }
        );
        acStreamEl.addEventListener('click', (e) => {
          const revealBtn = e.target?.closest?.('[data-reveal-older-seg]');
          if (revealBtn) {
            revealNextOlderSegmentInPlace();
          }
        });
      }
      bindGenUiInteractions(acStreamEl, {
        onNavigate: (view) => {
          if (view) ctx?.navigate?.(view);
        },
        onSendPrompt: (promptText) => {
          const cleanPrompt = String(promptText || '').trim();
          const comp = hostEl.querySelector('#acComposer');
          if (!cleanPrompt || !comp) return;
          comp.textContent = cleanPrompt;
          syncRichComposerState(comp);
          handleSend();
        },
        onCopy: (_val, info) => {
          toast(info?.ok === false ? '复制失败' : '已复制到剪贴板', info?.ok === false ? 'warn' : 'ok');
        },
      });
    }

    const fileInputEl = hostEl.querySelector('#acFileInput');
    hostEl.querySelector('#acBtnAttach')?.addEventListener('click', () => {
      fileInputEl?.click();
    });
    fileInputEl?.addEventListener('change', (e) => {
      if (e.target.files?.length) {
        handleChatFilesUpload(e.target.files);
        e.target.value = '';
      }
    });

    const composerWrap = hostEl.querySelector('#acComposerWrap');
    if (composerWrap) {
      composerWrap.addEventListener('dragover', (e) => {
        e.preventDefault();
        composerWrap.classList.add('is-dragover');
      });
      composerWrap.addEventListener('dragleave', (e) => {
        if (!composerWrap.contains(e.relatedTarget)) {
          composerWrap.classList.remove('is-dragover');
        }
      });
      composerWrap.addEventListener('drop', (e) => {
        e.preventDefault();
        composerWrap.classList.remove('is-dragover');
        if (e.dataTransfer?.files?.length) {
          handleChatFilesUpload(e.dataTransfer.files);
        }
      });
    }

    const composer = hostEl.querySelector('#acComposer');
    if (composer) {
      composer.addEventListener('click', (e) => {
        const rmBtn = e.target?.closest?.('[data-remove-inline-chip]');
        if (rmBtn) {
          e.preventDefault();
          e.stopPropagation();
          rmBtn.closest('.ac-inline-chip')?.remove();
          syncRichComposerState(composer);
        }
      });

      composer.addEventListener('paste', (e) => {
        const items = Array.from(e.clipboardData?.items || []);
        const imgFiles = items
          .filter((it) => it.kind === 'file' && String(it.type || '').startsWith('image/'))
          .map((it) => it.getAsFile())
          .filter(Boolean);
        if (imgFiles.length) {
          e.preventDefault();
          handleChatFilesUpload(imgFiles);
          return;
        }
        e.preventDefault();
        const plain = e.clipboardData?.getData('text/plain') || '';
        insertPlainTextAtCaret(composer, plain);
      });

      composer.addEventListener('input', () => {
        syncRichComposerState(composer);
        const beforeCaret = getTextBeforeCaret(composer);
        const m = beforeCaret.match(/(?:^|\s)@([^\s@]*)$/);
        const skm = !m ? beforeCaret.match(/(?:^|\s)\/([^\s/]*)$/) : null;
        if (m) {
          skillMenuOpen = false;
          hostEl.querySelector('#acSkillPop')?.classList.remove('open');
          const mentionPool = getMentionableRolesForCurrentRoom();
          const q = m[1].toLowerCase();
          mentionCandidates = mentionPool.filter(
            (r) =>
              !q ||
              r.name.toLowerCase().includes(q) ||
              r.id.toLowerCase().includes(q) ||
              (r.roleDesc || r.desc || '').toLowerCase().includes(q)
          );
          mentionIdx = 0;
          mentionOpen = mentionCandidates.length > 0;
          const pop = hostEl.querySelector('#acMentionPop');
          if (pop) {
            pop.classList.toggle('open', mentionOpen);
            pop.innerHTML = mentionCandidates
              .map(
                (r, i) => `
              <button type="button" class="ac-mention-opt ${i === mentionIdx ? 'selected' : ''}" data-pick-mention="@${esc(r.name)}">
                ${renderRoleAvatar(r, '')}
                <div style="min-width:0;flex:1;">
                  <div style="font-size:12.5px;font-weight:650;">@${esc(r.name)} <span class="mono" style="font-size:10px;color:var(--text-muted);">(${esc(r.id)})</span></div>
                  <div style="font-size:11px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.roleDesc || r.desc || '')}</div>
                </div>
              </button>
            `
              )
              .join('');
            pop.querySelectorAll('[data-pick-mention]').forEach((b) => {
              b.addEventListener('click', () => applyMentionChoice(b.getAttribute('data-pick-mention')));
            });
          }
        } else if (skm) {
          mentionOpen = false;
          hostEl.querySelector('#acMentionPop')?.classList.remove('open');
          const q = skm[1].toLowerCase();
          skillCandidates = computeSlashCandidates(q);
          skillMenuIdx = 0;
          skillMenuOpen = true;
          const skPop = hostEl.querySelector('#acSkillPop');
          if (skPop) {
            skPop.classList.toggle('open', skillMenuOpen);
            skPop.innerHTML = renderSkillPopoverInnerHtml();
            bindSkillPopEvents(skPop);
          }
        } else {
          if (mentionOpen) {
            mentionOpen = false;
            hostEl.querySelector('#acMentionPop')?.classList.remove('open');
          }
          if (skillMenuOpen) {
            skillMenuOpen = false;
            hostEl.querySelector('#acSkillPop')?.classList.remove('open');
          }
        }
      });

      composer.addEventListener('keydown', (e) => {
        if (mentionOpen && mentionCandidates.length) {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            mentionIdx = (mentionIdx + 1) % mentionCandidates.length;
            hostEl.querySelectorAll('#acMentionPop .ac-mention-opt').forEach((el, i) => {
              el.classList.toggle('selected', i === mentionIdx);
            });
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            mentionIdx = (mentionIdx - 1 + mentionCandidates.length) % mentionCandidates.length;
            hostEl.querySelectorAll('#acMentionPop .ac-mention-opt').forEach((el, i) => {
              el.classList.toggle('selected', i === mentionIdx);
            });
            return;
          }
          if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            applyMentionChoice(`@${mentionCandidates[mentionIdx].name}`);
            return;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            mentionOpen = false;
            hostEl.querySelector('#acMentionPop')?.classList.remove('open');
            return;
          }
        }
        if (skillMenuOpen) {
          if (e.key === 'Escape') {
            e.preventDefault();
            skillMenuOpen = false;
            hostEl.querySelector('#acSkillPop')?.classList.remove('open');
            return;
          }
          if (skillCandidates.length) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              skillMenuIdx = (skillMenuIdx + 1) % skillCandidates.length;
              hostEl.querySelectorAll('#acSkillPop .ac-mention-opt').forEach((el, i) => {
                el.classList.toggle('selected', i === skillMenuIdx);
                if (i === skillMenuIdx) el.scrollIntoView({ block: 'nearest' });
              });
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              skillMenuIdx = (skillMenuIdx - 1 + skillCandidates.length) % skillCandidates.length;
              hostEl.querySelectorAll('#acSkillPop .ac-mention-opt').forEach((el, i) => {
                el.classList.toggle('selected', i === skillMenuIdx);
                if (i === skillMenuIdx) el.scrollIntoView({ block: 'nearest' });
              });
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              applySkillChoice(skillCandidates[skillMenuIdx].id);
              return;
            }
          }
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          if (e.isComposing || e.keyCode === 229 || isImeComposing) return;
          e.preventDefault();
          handleSend();
        }
      });
    }

    hostEl.querySelector('#acBtnAt')?.addEventListener('click', () => {
      skillMenuOpen = false;
      hostEl.querySelector('#acSkillPop')?.classList.remove('open');
      mentionCandidates = getMentionableRolesForCurrentRoom();
      if (mentionCandidates.length === 0) {
        mentionOpen = false;
        hostEl.querySelector('#acMentionPop')?.classList.remove('open');
        return;
      }
      mentionIdx = 0;
      mentionOpen = !mentionOpen;
      const pop = hostEl.querySelector('#acMentionPop');
      if (pop) {
        pop.classList.toggle('open', mentionOpen);
        if (mentionOpen) {
          pop.innerHTML = mentionCandidates
            .map(
              (r, i) => `
            <button type="button" class="ac-mention-opt ${i === mentionIdx ? 'selected' : ''}" data-pick-mention="@${esc(r.name)}">
              ${renderRoleAvatar(r, '')}
              <div style="min-width:0;flex:1;">
                <div style="font-size:12.5px;font-weight:650;">@${esc(r.name)} <span class="mono" style="font-size:10px;color:var(--text-muted);">(${esc(r.id)})</span></div>
                <div style="font-size:11px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.roleDesc || r.desc || '')}</div>
              </div>
            </button>
          `
            )
            .join('');
          pop.querySelectorAll('[data-pick-mention]').forEach((b) => {
            b.addEventListener('click', () => applyMentionChoice(b.getAttribute('data-pick-mention')));
          });
        }
      }
      focusRichComposerEnd(hostEl.querySelector('#acComposer'));
    });

    hostEl.querySelector('#acBtnSkill')?.addEventListener('click', () => {
      mentionOpen = false;
      hostEl.querySelector('#acMentionPop')?.classList.remove('open');
      skillCandidates = computeSlashCandidates('');
      skillMenuIdx = 0;
      skillMenuOpen = !skillMenuOpen;
      const skPop = hostEl.querySelector('#acSkillPop');
      if (skPop) {
        skPop.classList.toggle('open', skillMenuOpen);
        if (skillMenuOpen) {
          skPop.innerHTML = renderSkillPopoverInnerHtml();
          bindSkillPopEvents(skPop);
        }
      }
      focusRichComposerEnd(hostEl.querySelector('#acComposer'));
    });

    hostEl.querySelector('#acBtnSend')?.addEventListener('click', handleSend);

    // Studio config save & test
    hostEl.querySelector('#acBtnTestConn')?.addEventListener('click', async () => {
      try {
        const res = await apiPost('/api/agent-chat/test-connection', {
          dshUrl: hostEl.querySelector('#acCfgUrl')?.value.trim(),
          apiToken: hostEl.querySelector('#acCfgToken')?.value.trim() || undefined,
          tlsInsecure: Boolean(hostEl.querySelector('#acCfgTls')?.checked),
        });
        if (res.connected) {
          toast(`12 号主机 DSH 连接成功（延迟 ${res.latencyMs}ms）`, 'ok');
        } else {
          toast(`连接失败：${res.error || '请检查地址或 Token'}`, 'danger');
        }
      } catch (err) {
        toast(err?.message || '连通性测试失败', 'danger');
      }
    });

    hostEl.querySelector('#acBtnSaveConfig')?.addEventListener('click', async () => {
      try {
        const payload = {
          dshUrl: hostEl.querySelector('#acCfgUrl')?.value.trim(),
          modelGatewayUrl: hostEl.querySelector('#acCfgGatewayUrl')?.value.trim() || '',
          executionMode: hostEl.querySelector('#acCfgExecMode')?.value || 'dsh_role',
          tlsInsecure: Boolean(hostEl.querySelector('#acCfgTls')?.checked),
          continuousWindowSec: Number(hostEl.querySelector('#acCfgContSec')?.value || 180),
          idleSplitMinutes: Number(hostEl.querySelector('#acCfgIdleMin')?.value || 30),
          contextBudgetTokens: Number(hostEl.querySelector('#acCfgBudget')?.value || 12000),
          autoEgmReview: Boolean(hostEl.querySelector('#acCfgEgm')?.checked),
        };
        const rawToken = hostEl.querySelector('#acCfgToken')?.value.trim();
        const clearToken = Boolean(hostEl.querySelector('#acCfgClearToken')?.checked);
        if (clearToken) payload.clearToken = true;
        else if (rawToken) payload.apiToken = rawToken;
        const rawGwKey = hostEl.querySelector('#acCfgGatewayKey')?.value.trim();
        const clearGwKey = Boolean(hostEl.querySelector('#acCfgClearGatewayKey')?.checked);
        if (clearGwKey) payload.clearModelGatewayKey = true;
        else if (rawGwKey) payload.modelGatewayKey = rawGwKey;
        await apiPut('/api/agent-chat/config', payload);
        toast('AI 引擎与对话偏好已保存', 'ok');
        await fetchBootstrap({ silent: true });
      } catch (err) {
        toast(err?.message || '保存配置失败', 'danger');
      }
    });
  }

  function render({ preserveFocus = false, scrollBottom = false, stickIfNearBottom = false } = {}) {
    if (destroyed) return;
    const activeEl = document.activeElement;
    const prevFocusedId =
      preserveFocus &&
      activeEl &&
      hostEl.contains(activeEl) &&
      activeEl.id &&
      (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')
        ? activeEl.id
        : null;
    const prevSelStart =
      prevFocusedId && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null;
    const prevSelEnd =
      prevFocusedId && typeof activeEl.selectionEnd === 'number' ? activeEl.selectionEnd : prevSelStart;

    const prevStream = hostEl.querySelector('#acStream');
    const prevStreamScrollTop = prevStream ? prevStream.scrollTop : null;
    const streamWasNearBottom = prevStream
      ? prevStream.scrollHeight - prevStream.scrollTop - prevStream.clientHeight <= 80
      : true;
    const prevWinScrollY = pageMode !== 'chat' ? window.scrollY : null;
    const prevSchedulesScrollTop = hostEl.querySelector('.ac-schedules')?.scrollTop ?? null;
    const prevUsageScrollTop = hostEl.querySelector('.ac-usage')?.scrollTop ?? null;
    const prevMcpScrollTop = hostEl.querySelector('.ac-mcp')?.scrollTop ?? null;
    const prevMcpCatalogScrollTop = hostEl.querySelector('.ac-mcp-catalog-list')?.scrollTop ?? null;
    const prevStudioScrollTop = hostEl.querySelector('.ac-studio')?.scrollTop ?? null;
    const prevRoleListScrollTop = hostEl.querySelector('.ac-roles-list-scroll')?.scrollTop ?? null;
    const prevRoleEditorScrollTop = hostEl.querySelector('.ac-role-editor-pane')?.scrollTop ?? null;
    const prevModelsTableScrollTop = hostEl.querySelector('.ac-models-table-scroll')?.scrollTop ?? null;
    const prevRoomListScrollTop = hostEl.querySelector('.ac-room-list')?.scrollTop ?? null;
    const prevRightBodyScrollTop = hostEl.querySelector('.ac-right-body')?.scrollTop ?? null;

    if (loading) {
      const loadingMsg =
        pageMode === 'schedules'
          ? '正在同步 12 号机 DSH 计划池与本地 5 段 Cron 引擎…'
          : pageMode === 'usage'
            ? '正在汇总模型家族实时额度与 LiteLLM 网关计量…'
            : pageMode === 'settings'
              ? '正在加载 12 号机 DSH 角色池与全站 42 项 MCP 工具目录…'
              : '正在加载多角色协作聊天室与 12 号主机 DSH 角色池…';
      hostEl.innerHTML = `<div class="ac-pane" style="padding:36px;text-align:center;color:var(--text-muted);">${esc(loadingMsg)}</div>`;
      return;
    }

    if (loadError) {
      hostEl.innerHTML = `
        <div class="ac-pane" style="padding:36px;text-align:center;gap:12px;align-items:center;">
          <div style="font-size:14px;font-weight:700;color:var(--danger-text);">${esc(loadError)}</div>
          <button type="button" class="ac-btn primary" id="acRetryBoot">重试加载</button>
        </div>
      `;
      hostEl.querySelector('#acRetryBoot')?.addEventListener('click', () => {
        if (pageMode === 'usage') fetchUsage({ days: usageDays });
        else if (pageMode === 'schedules') fetchSchedules();
        else if (pageMode === 'settings') {
          fetchBootstrap();
          fetchMcpOverview({ silent: true });
        } else {
          fetchBootstrap();
        }
      });
      return;
    }

    unmountBrainPane();

    if (pageMode === 'chat') {
      hostEl.innerHTML = `
        <div class="ac-root ac-root-chat">
          ${renderChatWorkspace()}
        </div>
      `;
      lastRenderedRoomId = activeRoomId;
      lastRenderedStreamSig = computeStreamSignature();
    } else if (pageMode === 'schedules') {
      hostEl.innerHTML = `
        <div class="ac-root ac-root-page">
          ${renderSchedulesView()}
        </div>
      `;
    } else if (pageMode === 'usage') {
      hostEl.innerHTML = `
        <div class="ac-root ac-root-page">
          ${renderUsageView()}
        </div>
      `;
    } else {
      hostEl.innerHTML = `
        <div class="ac-root ac-root-page">
          ${renderAiSettingsView()}
        </div>
      `;
    }

    bindEvents();
    requestAnimationFrame(() => syncLeftRailEnhancements());

    const nextStream = hostEl.querySelector('#acStream');
    if (nextStream) {
      if (scrollBottom || (stickIfNearBottom && streamWasNearBottom)) {
        nextStream.scrollTop = nextStream.scrollHeight;
      } else if (prevStreamScrollTop !== null) {
        nextStream.scrollTop = prevStreamScrollTop;
      }
    }
    const nextSchedules = hostEl.querySelector('.ac-schedules');
    if (nextSchedules && prevSchedulesScrollTop !== null) nextSchedules.scrollTop = prevSchedulesScrollTop;
    const nextUsage = hostEl.querySelector('.ac-usage');
    if (nextUsage && prevUsageScrollTop !== null) nextUsage.scrollTop = prevUsageScrollTop;
    const nextMcp = hostEl.querySelector('.ac-mcp');
    if (nextMcp && prevMcpScrollTop !== null) nextMcp.scrollTop = prevMcpScrollTop;
    const nextMcpCat = hostEl.querySelector('.ac-mcp-catalog-list');
    if (nextMcpCat && prevMcpCatalogScrollTop !== null) nextMcpCat.scrollTop = prevMcpCatalogScrollTop;
    const nextStudio = hostEl.querySelector('.ac-studio');
    if (nextStudio && prevStudioScrollTop !== null) nextStudio.scrollTop = prevStudioScrollTop;
    const nextRoleList = hostEl.querySelector('.ac-roles-list-scroll');
    if (nextRoleList && prevRoleListScrollTop !== null) nextRoleList.scrollTop = prevRoleListScrollTop;
    const nextRoleEditor = hostEl.querySelector('.ac-role-editor-pane');
    if (nextRoleEditor && prevRoleEditorScrollTop !== null) nextRoleEditor.scrollTop = prevRoleEditorScrollTop;
    const nextModelsTable = hostEl.querySelector('.ac-models-table-scroll');
    if (nextModelsTable && prevModelsTableScrollTop !== null) nextModelsTable.scrollTop = prevModelsTableScrollTop;
    const nextRoomList = hostEl.querySelector('.ac-room-list');
    if (nextRoomList && prevRoomListScrollTop !== null) nextRoomList.scrollTop = prevRoomListScrollTop;
    const nextRightBody = hostEl.querySelector('.ac-right-body');
    if (nextRightBody && prevRightBodyScrollTop !== null) nextRightBody.scrollTop = prevRightBodyScrollTop;
    if (prevWinScrollY !== null && preserveFocus) {
      window.scrollTo(0, prevWinScrollY);
    }

    if (prevFocusedId) {
      const nextInput = hostEl.querySelector(`#${CSS.escape(prevFocusedId)}`);
      if (nextInput) {
        nextInput.focus();
        if (typeof prevSelStart === 'number' && typeof nextInput.setSelectionRange === 'function') {
          try {
            nextInput.setSelectionRange(prevSelStart, prevSelEnd ?? prevSelStart);
          } catch {
            // input types like number/date/time do not support setSelectionRange
          }
        }
      }
    }
  }

  const onCompStart = () => {
    isImeComposing = true;
  };
  const onCompEnd = () => {
    isImeComposing = false;
  };
  hostEl.addEventListener('compositionstart', onCompStart);
  hostEl.addEventListener('compositionend', onCompEnd);

  const onDocClick = (e) => {
    if (ctxPopoverOpen && !e.target?.closest?.('.ac-ctx-wrap')) {
      ctxPopoverOpen = false;
      hostEl.querySelector('#acCtxPopover')?.classList.remove('open');
    }
    if (
      sessionPopOpen &&
      !e.target?.closest?.('#acSessionPop') &&
      !e.target?.closest?.('#acBtnSessionSwitch')
    ) {
      sessionPopOpen = false;
      syncSessionPopoverInPlace();
    }
  };
  const onDocKeydown = (e) => {
    if ((e.metaKey || e.ctrlKey) && String(e.key || '').toLowerCase() === 'k') {
      if (!document.getElementById('activeModalBackdrop')) {
        e.preventDefault();
        openHistorySearchModal();
        return;
      }
    }
    if (e.key === 'Escape') {
      if (sessionPopOpen) {
        sessionPopOpen = false;
        syncSessionPopoverInPlace();
        return;
      }
      if (btwOpen && !document.getElementById('activeModalBackdrop')) {
        closeBtwWidget();
        return;
      }
      if (ctxPopoverOpen) {
        ctxPopoverOpen = false;
        hostEl.querySelector('#acCtxPopover')?.classList.remove('open');
        return;
      }
      if (mentionOpen || skillMenuOpen) {
        mentionOpen = false;
        skillMenuOpen = false;
        hostEl.querySelector('#acMentionPop')?.classList.remove('open');
        hostEl.querySelector('#acSkillPop')?.classList.remove('open');
        return;
      }
      const actEl = document.activeElement;
      const isEditingInput = Boolean(
        actEl &&
          (actEl.tagName === 'INPUT' ||
            actEl.tagName === 'TEXTAREA' ||
            actEl.tagName === 'SELECT' ||
            actEl.isContentEditable)
      );
      if (
        !isEditingInput &&
        !document.getElementById('activeModalBackdrop') &&
        pageMode === 'chat' &&
        isSubagentRoom(activeRoom())
      ) {
        e.preventDefault();
        returnToParentRoom();
      }
    }
  };
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKeydown);

  const unbindHostAvatarErr = bindAvatarImageFallback(hostEl);

  absorbRouteParams(ctx?.consumeRouteParams?.());

  const expectedViewName =
    pageMode === 'schedules'
      ? 'agent-schedules'
      : pageMode === 'usage'
        ? 'agent-usage'
        : pageMode === 'settings'
          ? 'agent-settings'
          : 'agent-chat';

  const unsubStore = ctx?.store?.subscribe?.((nextState) => {
    if (destroyed || nextState.currentView !== expectedViewName || !nextState.routeParams) return;
    const rp = ctx.consumeRouteParams?.();
    if (!absorbRouteParams(rp)) return;
    if (pageMode === 'chat' && !loading) {
      applyPendingChatNavigation();
    } else if (pageMode === 'settings' && !loading) {
      if (pendingOpenCreateRole) {
        pendingOpenCreateRole = false;
        openCreateRoleModal();
      }
      render({ preserveFocus: false });
    }
  });

  const onSelectChannelEvent = (e) => {
    if (destroyed || pageMode !== 'chat') return;
    const detail = e?.detail || {};
    if (detail.roomId) {
      let targetId = String(detail.roomId);
      // Hybrid Left Rail model: clicking 小黑助手 selects current active assistant session or most recently updated non-archived assistant session
      if (targetId === ASSISTANT_ROOM_ID && !detail.explicitSession) {
        const curRm = activeRoom();
        if (isAssistantRoom(curRm) && !curRm.archived) {
          targetId = curRm.id;
        } else {
          const remembered = lastActiveSessionByGroup.get(ASSISTANT_SESSION_GROUP_ID);
          const rememberedRoom = remembered ? rooms.find((r) => r.id === remembered && !r.archived) : null;
          if (rememberedRoom) {
            targetId = rememberedRoom.id;
          } else {
            const latestAsst = rooms
              .filter((r) => isAssistantRoom(r) && !r.archived)
              .sort((a, b) => (Date.parse(b.updatedAt || b.createdAt || '') || 0) - (Date.parse(a.updatedAt || a.createdAt || '') || 0))[0];
            if (latestAsst) targetId = latestAsst.id;
          }
        }
      } else {
        // Hybrid Left Rail DM model: if clicking a DM group's role, return to its remembered active session if still active
        const targetRoom = rooms.find((r) => r.id === targetId);
        if (targetRoom && isDmRoom(targetRoom) && !detail.explicitSession) {
          const sg = getRoomSessionGroupId(targetRoom);
          const remembered = sg ? lastActiveSessionByGroup.get(sg) : '';
          const rememberedRoom = remembered ? rooms.find((r) => r.id === remembered && !r.archived) : null;
          if (rememberedRoom) targetId = rememberedRoom.id;
        }
      }
      selectChannelInPlace(targetId, {
        jumpMsgId: detail.jumpMsgId || '',
        focusComposer: Boolean(detail.focusComposer),
      });
    }
  };

  const onOpenNewChannelEvent = () => {
    if (destroyed || pageMode !== 'chat') return;
    openCreateRoomModal();
  };

  const onExternalChannelsSync = (e) => {
    if (destroyed) return;
    const detail = e?.detail || {};
    if (detail.source === 'agent-chat') return;
    if (Array.isArray(detail.rooms) && detail.rooms.length) {
      rooms = normalizeRoomsList(detail.rooms);
    } else if (detail.room && detail.room.id) {
      const norm = normalizeRoomContract(detail.room);
      const idx = rooms.findIndex((r) => r.id === norm.id);
      if (idx >= 0) rooms[idx] = { ...rooms[idx], ...norm };
      else rooms = [...rooms, norm];
    }
    const updatedMap = new Map(rooms.map((r) => [r.id, r]));
    messages = messages.map((m) => {
      const scId = m?.spawnedChannel?.roomId;
      if (scId && updatedMap.has(scId)) {
        const rm = updatedMap.get(scId);
        return {
          ...m,
          spawnedChannel: {
            ...m.spawnedChannel,
            name: rm.name || m.spawnedChannel.name,
            archived: Boolean(rm.archived),
          },
        };
      }
      return m;
    });
    if (pageMode === 'chat' && !loading) {
      render({ preserveFocus: true });
    }
  };

  const onAssistantMessagesUpdated = (e) => {
    if (destroyed || pageMode !== 'chat' || loading) return;
    if (e?.detail?.source === 'agent-chat') return;
    if (activeRoomId === ASSISTANT_ROOM_ID || isAssistantRoom(activeRoom())) {
      fetchRoomMessages({ silent: true, scrollBottom: true });
      schedulePoll();
    }
  };

  const scheduleSseRoomRefetch = () => {
    if (destroyed || pageMode !== 'chat' || loading || !activeRoomId) return;
    if (sseRefetchTimer) {
      clearTimeout(sseRefetchTimer);
    }
    sseRefetchTimer = setTimeout(async () => {
      sseRefetchTimer = null;
      if (destroyed || pageMode !== 'chat' || loading || !activeRoomId) return;
      await fetchRoomMessages({ silent: true, scrollBottom: false });
      schedulePoll();
    }, 120);
  };

  const onSseState = (e) => {
    if (destroyed) return;
    const nextConnected = Boolean(e?.detail?.connected);
    const wasConnected = sseConnected;
    sseConnected = nextConnected;
    if (pageMode === 'chat' && !loading && !wasConnected && nextConnected && activeRoomId) {
      fetchRoomMessages({ silent: true, scrollBottom: false });
    }
    schedulePoll();
  };

  const onSseEvent = (e) => {
    if (destroyed || pageMode !== 'chat' || loading) return;
    const ev = e?.detail;
    if (!ev || typeof ev !== 'object') return;

    if (ev.type === 'message_delta' && ev.roomId === activeRoomId && ev.messageId) {
      const target = messages.find((m) => m.id === ev.messageId);
      if (target && (target.status === 'queued' || target.status === 'running')) {
        sessionRunningMsgIds.add(ev.messageId);
        if (typeof ev.content === 'string') target.content = ev.content;
        if (typeof ev.thinkingText === 'string') target.thinkingText = ev.thinkingText;
        if (Array.isArray(ev.traces)) target.traces = ev.traces;
        target.status = 'running';
        if (ev.at) target.updatedAt = ev.at;

        const streamElNow = hostEl.querySelector('#acStream');
        const bubbleExists = Boolean(
          streamElNow && streamElNow.querySelector(`.ac-msg[data-msg-id="${CSS.escape(ev.messageId)}"]`)
        );
        if (typeof ev.content === 'string' && ev.content && bubbleExists && !hasSilentStreamRenderBlocker()) {
          feedStreamReveal(ev.messageId, ev.content, { isServerStreaming: true });
        } else if (sseDeltaRafId === null) {
          sseDeltaRafId = requestAnimationFrame(() => {
            sseDeltaRafId = null;
            if (destroyed || pageMode !== 'chat' || loading) return;
            if (hasSilentStreamRenderBlocker()) return;
            const curStream = hostEl.querySelector('#acStream');
            if (curStream && lastRenderedRoomId === activeRoomId) {
              updateChatStageInPlace({ stickIfNearBottom: !userDetachedScroll });
            }
          });
        }
      } else if (!target) {
        scheduleSseRoomRefetch();
      }
      return;
    }

    if (
      ev.type === 'subagent_updated' ||
      ev.type === 'subagent_created' ||
      ev.type === 'subagent_done'
    ) {
      const parentId = String(ev.parentRoomId || ev.subagent?.parentRoomId || '').trim();
      const subId = String(ev.subagentId || ev.subagent?.id || '').trim();
      const action = String(ev.action || '').trim().toLowerCase();

      if (action === 'deleted' && subId) {
        removeSubagentRoom(subId, parentId);
        if (activeRoomId === subId) {
          toast('该子代理已被移除，已返回父会话', 'info');
          returnToParentRoom();
          return;
        }
        refreshSessionRailDom();
        if (parentId && activeRoomId === parentId) {
          updateChatStageInPlace({ forceStream: true, scrollBottom: false, stickIfNearBottom: false });
          scheduleSseRoomRefetch();
        }
        return;
      }

      const prevSub = subId ? getSubagentById(subId) : null;
      const prevState = prevSub?.subagentState || '';
      let normSub = null;
      if (ev.subagent && typeof ev.subagent === 'object') {
        normSub = upsertSubagentRoom({
          ...ev.subagent,
          id: subId || ev.subagent.id,
          parentRoomId: parentId || ev.subagent.parentRoomId,
          kind: 'subagent',
        });
      } else if (subId && prevSub && action) {
        const nextSt = ['running', 'standby', 'failed', 'cancelled', 'readonly'].includes(action)
          ? action
          : prevSub.subagentState;
        normSub = upsertSubagentRoom({ ...prevSub, subagentState: nextSt });
      } else if (subId && parentId) {
        const nextSt = ['running', 'standby', 'failed', 'cancelled', 'readonly'].includes(action)
          ? action
          : 'running';
        normSub = upsertSubagentRoom({
          id: subId,
          parentRoomId: parentId,
          kind: 'subagent',
          subagentState: nextSt,
        });
      }

      const curState = normSub?.subagentState || action;
      const isDoneTransition =
        action === 'standby' ||
        action === 'failed' ||
        action === 'done' ||
        action === 'completed' ||
        (prevState === 'running' && (curState === 'standby' || curState === 'failed'));

      if (isDoneTransition && subId && subId !== activeRoomId) {
        unreadDoneSubagentIds.add(subId);
        const dedupeKey = `${subId}:${curState}:${ev.at || ev.parentMessageId || Math.floor(Date.now() / 3000)}`;
        if (!notifiedSubagentDoneKeys.has(dedupeKey)) {
          notifiedSubagentDoneKeys.add(dedupeKey);
          if (notifiedSubagentDoneKeys.size > 100) {
            const firstKey = notifiedSubagentDoneKeys.values().next().value;
            if (firstKey) notifiedSubagentDoneKeys.delete(firstKey);
          }
          if (normSub) {
            showSessionDoneToast(normSub, curState === 'failed' ? 'failed' : 'completed');
          }
          playSoftCompletionChime(curState === 'failed');
        }
      }

      refreshSessionRailDom();

      if (parentId && activeRoomId === parentId) {
        updateChatStageInPlace({ forceStream: true, scrollBottom: false, stickIfNearBottom: !userDetachedScroll });
        scheduleSseRoomRefetch();
      } else if (subId && activeRoomId === subId) {
        const stateChanged = Boolean(prevState && curState && prevState !== curState);
        if (stateChanged) {
          render({ preserveFocus: true });
        } else {
          updateChatStageInPlace({ scrollBottom: false, stickIfNearBottom: !userDetachedScroll });
        }
        scheduleSseRoomRefetch();
      }
      return;
    }

    if (ev.type === 'room_deleted' || (ev.type === 'room_updated' && ev.action === 'deleted')) {
      if (ev.roomId && ev.roomId === activeRoomId) {
        if (isSubagentRoom(activeRoom())) {
          toast('该子代理已被移除，已返回父会话', 'info');
          returnToParentRoom();
        } else {
          fetchBootstrap({ silent: true });
        }
        return;
      }
      if (ev.roomId) {
        const prevLen = rooms.length;
        rooms = rooms.filter((r) => r.id !== ev.roomId);
        if (rooms.length !== prevLen) {
          broadcastChannelsSync('agent-chat');
        }
        refreshSessionRailDom();
        fetchSessionsForCurrentGroup({ silent: true });
      }
      return;
    }

    if (ev.type === 'message_created' && ev.roomId && (ev.status === 'running' || ev.status === 'queued')) {
      if (!getSubagentById(ev.roomId)) {
        runningAlertSessionIds.add(ev.roomId);
        syncSessionPopoverInPlace();
      }
    }

    const evStatusLower = String(ev.status || '').toLowerCase();
    const isTerminalMsgStatus = ['completed', 'failed', 'cancelled', 'error', 'expired'].includes(evStatusLower);

    if (ev.type === 'message_updated' && isTerminalMsgStatus && ev.roomId === activeRoomId && ev.messageId) {
      const target = messages.find((m) => m.id === ev.messageId);
      if (target) {
        target.status = ev.status;
        if (typeof ev.content === 'string') target.content = ev.content;
        if (ev.at) target.updatedAt = ev.at;
      }
      finishStreamRevealNow(ev.messageId);
    }

    if (ev.type === 'message_updated' && ev.roomId && evStatusLower === 'cancelled') {
      if (runningAlertSessionIds.delete(ev.roomId)) {
        syncSessionPopoverInPlace();
      }
    }

    if (ev.type === 'message_updated' && ev.roomId && (ev.status === 'completed' || ev.status === 'failed')) {
      if (!getSubagentById(ev.roomId)) {
        handleSessionCompletionSignal({
          roomId: ev.roomId,
          messageId: ev.messageId,
          status: ev.status,
        });
        if (ev.roomId !== activeRoomId) {
          fetchSessionsForCurrentGroup({ silent: true });
        }
      }
    }

    if (
      ev.roomId === activeRoomId &&
      (ev.type === 'message_created' ||
        ev.type === 'message_updated' ||
        ev.type === 'message_deleted' ||
        ev.type === 'todos_updated' ||
        ev.type === 'room_updated')
    ) {
      scheduleSseRoomRefetch();
    }
  };

  window.addEventListener('homenet:select-channel', onSelectChannelEvent);
  window.addEventListener('homenet:open-new-channel', onOpenNewChannelEvent);
  window.addEventListener('homenet:channels-sync', onExternalChannelsSync);
  window.addEventListener('homenet:assistant-messages-updated', onAssistantMessagesUpdated);
  window.addEventListener('homenet:sse-event', onSseEvent);
  window.addEventListener('homenet:sse-state', onSseState);

  const onVisChange = () => {
    if (!destroyed && !document.hidden && pageMode === 'chat') {
      if (origDocTitle && document.title !== origDocTitle) {
        document.title = origDocTitle;
      }
      fetchRoomMessages({ silent: true, scrollBottom: false });
      schedulePoll();
    }
  };
  document.addEventListener('visibilitychange', onVisChange);

  if (pageMode === 'schedules') {
    await Promise.all([fetchBootstrap({ silent: true }), fetchSchedules({ silent: false })]);
  } else if (pageMode === 'usage') {
    await fetchUsage({ days: usageDays, silent: false });
  } else if (pageMode === 'settings') {
    await Promise.all([fetchBootstrap({ silent: false }), fetchMcpOverview({ silent: true })]);
  } else {
    await fetchBootstrap({ silent: false });
  }

  return () => {
    destroyed = true;
    try {
      brainPaneHandle?.destroy?.();
      proactiveSettingsHandle?.destroy?.();
      roleMemoryPanelHandle?.destroy?.();
    } catch {
      // ignore
    }
    brainPaneHandle = null;
    proactiveSettingsHandle = null;
    roleMemoryPanelHandle = null;
    htmlPreviewRegistry.clear();
    document.getElementById('acHtmlPreviewModal')?.remove();
    document.getElementById('acDoneToastStack')?.remove();
    document.getElementById('acSidebarSearchBtn')?.remove();
    document.getElementById('acSidebarAsstSessCount')?.remove();
    closeRoleAssignPopover();
    closeModelPickerPopover();
    closeMcpAddRolePopover();
    activeMcpDrawerRedraw = null;
    stopPolling();
    clearSsePendingTimers();
    stopStreamRevealEngine({ clearSession: true });
    stopThinkingClock();
    unbindHostAvatarErr();
    if (typeof unsubStore === 'function') unsubStore();
    hostEl.removeEventListener('compositionstart', onCompStart);
    hostEl.removeEventListener('compositionend', onCompEnd);
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onDocKeydown);
    document.removeEventListener('visibilitychange', onVisChange);
    window.removeEventListener('homenet:select-channel', onSelectChannelEvent);
    window.removeEventListener('homenet:open-new-channel', onOpenNewChannelEvent);
    window.removeEventListener('homenet:channels-sync', onExternalChannelsSync);
    window.removeEventListener('homenet:assistant-messages-updated', onAssistantMessagesUpdated);
    window.removeEventListener('homenet:sse-event', onSseEvent);
    window.removeEventListener('homenet:sse-state', onSseState);
  };
}

export async function renderView(hostEl, ctx) {
  return renderAgentHubView(hostEl, ctx, { mode: 'chat' });
}
