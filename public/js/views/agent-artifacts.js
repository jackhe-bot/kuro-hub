/**
 * Kuro Hub — 📦 产物管理 (#/agent-artifacts)
 * 文件管理器工作台（File Explorer）：
 * - 分页 1：📦 产物库（左侧目录树：全部/已收藏/角色产物/频道产物+日期子目录；右侧文件管理器：面包屑、子文件夹条+一键打包ZIP、表格/网格视图、批量打包下载/收藏/删除、图片灯箱、HTML 新标签打开、其余直下）
 * - 分页 2：🗄️ 存储与清理规则（NAS/挂载目录健康度、子目录路径模板与变量芯片、定时自动清理策略+预演/执行、多协议存储目标管理）
 */

import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from '../api.js?v=20261205v9';
import { closeModal, esc, openModal, renderViewLoadingStageHtml, toast } from '../components.js';
import { openUniversalArtifactPreviewModal } from '../artifact-preview-modal.js?v=20261212v153';
import {
  renderRoleAvatar,
  bindAvatarImageFallback,
} from './agent-chat.js?v=20261213v159';

const ART_ICONS = Object.freeze({
  package: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>`,
  hardDrive: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" x2="2" y1="12" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" x2="6.01" y1="16" y2="16"/><line x1="10" x2="10.01" y1="16" y2="16"/></svg>`,
  cloud: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>`,
  database: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/></svg>`,
  link: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`,
  globe: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>`,
  image: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>`,
  code: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`,
  fileText: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>`,
  settings: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  paperclip: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`,
  sliders: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/></svg>`,
  download: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>`,
  archive: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>`,
  refresh: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>`,
  plus: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg>`,
  zap: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg>`,
  eye: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>`,
  star: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
  starFilled: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
  externalLink: `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>`,
  trash: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`,
  clock: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
  folder: `<svg class="ac-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>`,
  folderFilled: `<svg class="ac-ico" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>`,
  calendar: `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="4" rx="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/></svg>`,
  hash: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" x2="20" y1="9" y2="9"/><line x1="4" x2="20" y1="15" y2="15"/><line x1="10" x2="8" y1="3" y2="21"/><line x1="16" x2="14" y1="3" y2="21"/></svg>`,
  chevronRight: `<svg class="ac-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>`,
  chevronDown: `<svg class="ac-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`,
  list: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/></svg>`,
  grid: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="7" height="7" x="3" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="14" rx="1.5"/><rect width="7" height="7" x="3" y="14" rx="1.5"/></svg>`,
  search: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`,
  edit: `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>`,
  check: `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5 9.8 17.5 19.5 7"/></svg>`,
  x: `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`,
  server: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/></svg>`,
  layers: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/></svg>`,
  panelLeft: `<svg class="ac-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/></svg>`,
  repeat: `<svg class="ac-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>`,
  users: `<svg class="ac-ico" width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
});

const DEFAULT_ARCHIVE_PRESET = 'role_room_date';
const DEFAULT_PATH_TEMPLATE = '{role}/{room}/{YYYY-MM-DD}/{title}-{shortId}.{ext}';

const ARCHIVE_PRESETS = Object.freeze([
  {
    id: 'role_room_date',
    label: '角色 / 对话 / 日期',
    desc: '按执行角色与会话目录隔离',
    tpl: '{role}/{room}/{YYYY-MM-DD}/{title}-{shortId}.{ext}',
  },
  {
    id: 'room_date',
    label: '对话 / 日期',
    desc: '按频道或私聊会话归集产出',
    tpl: '{room}/{YYYY-MM-DD}/{title}-{shortId}.{ext}',
  },
  {
    id: 'category_date',
    label: '产物类型 / 日期',
    desc: '按 HTML、图片、报告、代码分目录',
    tpl: '{category}/{YYYY-MM-DD}/{title}-{shortId}.{ext}',
  },
  {
    id: 'date_role',
    label: '日期 / 角色',
    desc: '按日期时间线回溯每日产物',
    tpl: '{YYYY-MM-DD}/{role}/{title}-{shortId}.{ext}',
  },
]);

const PATH_VAR_CHIPS = Object.freeze([
  { token: '{role}', hint: '产出角色名' },
  { token: '{room}', hint: '所属对话/频道名' },
  { token: '{category}', hint: '产物分类 (html/image/report/code/config/file)' },
  { token: '{YYYY-MM-DD}', hint: '日期 (2026-12-06)' },
  { token: '{YYYY}', hint: '年份' },
  { token: '{MM}', hint: '月份' },
  { token: '{DD}', hint: '日期' },
  { token: '{title}', hint: '文件标题' },
  { token: '{shortId}', hint: '8位短ID防重名' },
  { token: '{ext}', hint: '文件扩展名' },
]);

const RETENTION_PRESETS = Object.freeze([
  { days: 7, label: '7 天' },
  { days: 14, label: '14 天' },
  { days: 30, label: '30 天（推荐）' },
  { days: 90, label: '90 天' },
]);

const CATEGORY_TABS = Object.freeze([
  { id: 'all', label: '全部' },
  { id: 'html', label: 'HTML 页面' },
  { id: 'image', label: '图片' },
  { id: 'report', label: '报告' },
  { id: 'code', label: '代码' },
  { id: 'config', label: '配置' },
  { id: 'file', label: '文件' },
]);

const CATEGORY_META = Object.freeze({
  html: { label: 'HTML', tone: 'indigo', icon: ART_ICONS.globe },
  image: { label: '图片', tone: 'amber', icon: ART_ICONS.image },
  report: { label: '报告', tone: 'blue', icon: ART_ICONS.fileText },
  code: { label: '代码', tone: 'teal', icon: ART_ICONS.code },
  config: { label: '配置', tone: 'slate', icon: ART_ICONS.settings },
  file: { label: '文件', tone: 'slate', icon: ART_ICONS.paperclip },
});

const PROTOCOL_META = Object.freeze({
  local: { label: '本地', fullLabel: '本地 / 挂载目录', tone: 'teal', icon: ART_ICONS.hardDrive },
  smb: { label: 'SMB 2/3', fullLabel: 'SMB (2/3)', tone: 'amber', icon: ART_ICONS.server },
  webdav: { label: 'WebDAV', fullLabel: 'WebDAV', tone: 'blue', icon: ART_ICONS.cloud },
  openlist: { label: 'OpenList', fullLabel: 'OpenList (AList)', tone: 'indigo', icon: ART_ICONS.layers },
  s3: { label: 'S3', fullLabel: 'S3 兼容', tone: 'indigo', icon: ART_ICONS.database },
  http: { label: 'HTTP', fullLabel: 'HTTP / Webhook', tone: 'slate', icon: ART_ICONS.link },
});

function fmtBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  if (n < 1024 * 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `${(n / (1024 * 1024 * 1024 * 1024)).toFixed(2)} TB`;
}

function fmtTimeShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function fmtTimeFull(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

function getArtifactDateKey(art) {
  if (!art) return '未知日期';
  const explicit = String(art.dateKey || art.dateFolder || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(explicit)) return explicit;
  const sp = String(art.storagePath || '');
  const m = sp.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (m) return m[1];
  const d = new Date(art.createdAt || '');
  if (!Number.isNaN(d.getTime())) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }
  return '未知日期';
}

function getArtifactExt(art) {
  if (!art) return '';
  const rawExt = String(art.ext || '').trim().toLowerCase().replace(/^\.+/, '');
  if (rawExt) return rawExt;
  const fn = String(art.filename || art.storagePath || '').trim();
  const idx = fn.lastIndexOf('.');
  if (idx > 0 && idx < fn.length - 1) {
    return fn.slice(idx + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
  }
  return '';
}

function isSvgArtifact(art) {
  if (!art) return false;
  const ext = getArtifactExt(art);
  const mime = String(art.mimeType || '').toLowerCase();
  return ext === 'svg' || mime.includes('image/svg+xml');
}

function isHtmlOrSvgArtifact(art) {
  if (!art) return false;
  const cat = String(art.category || '').toLowerCase();
  const ext = getArtifactExt(art);
  const mime = String(art.mimeType || '').toLowerCase();
  return (
    cat === 'html' ||
    ext === 'html' ||
    ext === 'htm' ||
    ext === 'svg' ||
    mime.includes('text/html') ||
    mime.includes('image/svg+xml')
  );
}

function isImageArtifact(art) {
  if (!art) return false;
  if (isSvgArtifact(art)) return false;
  const m = String(art.mimeType || '').toLowerCase();
  const c = String(art.category || '').toLowerCase();
  return c === 'image' || m.startsWith('image/');
}

function effectiveCategoryFor(art) {
  if (isHtmlOrSvgArtifact(art)) return 'html';
  if (isImageArtifact(art)) return 'image';
  const c = String(art?.category || '').toLowerCase();
  if (CATEGORY_META[c]) return c;
  return 'file';
}

function categoryMetaFor(art) {
  return CATEGORY_META[effectiveCategoryFor(art)] || CATEGORY_META.file;
}

function resolveRoomKind(art) {
  if (!art) return 'channel';
  if (art.roomDisbanded || art.roomKind === 'disbanded') return 'disbanded';
  const k = String(art.roomKind || '').toLowerCase();
  if (k === 'assistant' || k === 'dm' || k === 'channel') return k;
  const rid = String(art.roomId || '');
  if (rid === 'room-assistant' || rid === 'assistant') return 'assistant';
  if (rid.startsWith('room-dm-')) return 'dm';
  if (!rid) return 'assistant';
  return 'channel';
}

function isChannelArtifact(art) {
  if (!art) return false;
  const rid = String(art.roomId || '').trim();
  const isPersonalRoom =
    !rid || rid === 'room-assistant' || rid === 'assistant' || rid.startsWith('room-dm-');
  if (art.roomDisbanded && !isPersonalRoom) return true;
  const st = String(art.scopeType || '').toLowerCase();
  if (st === 'channel') return true;
  if (st === 'role' || st === 'assistant' || st === 'dm' || st === 'upload' || st === 'personal') return false;
  const rk = String(art.roomKind || '').toLowerCase();
  if (rk === 'assistant' || rk === 'dm') return false;
  if (isPersonalRoom) return false;
  return rk === 'channel';
}

function resolveArtifactRoomLabel(art) {
  if (!art) return '未关联对话';
  const kind = resolveRoomKind(art);
  const raw = String(art.roomTitle || art.roomName || '').trim();
  if (kind === 'assistant') return raw || '主助理';
  if (raw && !/^room[-_]/i.test(raw)) return raw;
  if (kind === 'dm') return art.roleName ? `${art.roleName} · 私聊` : '私聊';
  return art.roomDisbanded ? '已解散频道' : '未命名频道';
}

function resolveRoleObj(art) {
  if (!art) return { id: 'chief', name: '主助理', avatar: 'chief', tone: 'blue' };
  const id = String(art.roleId || '').trim();
  const isUpload = !id && art.source === 'upload';
  const name = isUpload
    ? String(art.roleName || '').trim() || '用户上传'
    : String(art.roleName || '').trim() || id || '主助理';
  return {
    id: id || (isUpload ? '__upload__' : 'chief'),
    name,
    avatar: art.roleAvatar || (isUpload ? 'user' : id || 'chief'),
    tone: art.roleTone || (isUpload ? 'teal' : ''),
  };
}

function getRoleGroupKey(art) {
  const id = String(art?.roleId || '').trim();
  if (id) return id;
  if (art?.source === 'upload') return '__upload__';
  const name = String(art?.roleName || '').trim();
  return name ? `name:${name}` : 'chief';
}

function getChannelGroupKey(art) {
  const rid = String(art?.roomId || '').trim();
  if (rid) return rid;
  return `ch:${resolveArtifactRoomLabel(art)}`;
}

function resolveDisplayFilename(art) {
  if (!art) return '未命名文件';
  const title = String(art.title || '').trim();
  const fn = String(art.filename || '').trim();
  const ext = getArtifactExt(art);
  if (title) {
    if (ext && !title.toLowerCase().endsWith(`.${ext}`) && fn && fn.toLowerCase().endsWith(`.${ext}`)) {
      return `${title}.${ext}`;
    }
    return title;
  }
  return fn || art.id || '未命名文件';
}

function renderRoomPillCompact(art) {
  const kind = resolveRoomKind(art);
  const label = resolveArtifactRoomLabel(art);
  if (kind === 'disbanded') {
    return `<span class="ac-art-room-chip is-disbanded" title="原频道已解散，产物已保留">#${esc(label)} · 已解散</span>`;
  }
  if (kind === 'assistant') {
    return `<span class="ac-art-room-chip is-assistant" title="${esc(label)}">主助理</span>`;
  }
  if (kind === 'dm') {
    return `<span class="ac-art-room-chip is-dm" title="1v1 私聊 · ${esc(label)}">私聊</span>`;
  }
  return `<span class="ac-art-room-chip is-channel" title="#${esc(label)}">#${esc(label)}</span>`;
}

function isProtectedLocalTarget(t) {
  if (!t) return false;
  return Boolean(t.builtin || t.id === 'target-local-default' || t.id === 'local-default');
}

function isFileOnlyDeleteMode(mode) {
  const m = String(mode || '').toLowerCase();
  return m === 'file_only' || m === 'files_only' || m === 'keep_record' || m === 'keep_index' || m === 'index_only';
}

function resolveArchivePreset(presetId, pathTemplate) {
  const id = String(presetId || '').trim();
  const byId = ARCHIVE_PRESETS.find((p) => p.id === id);
  if (byId) return byId;
  const tpl = String(pathTemplate || '').trim();
  if (tpl) {
    const byTpl = ARCHIVE_PRESETS.find((p) => p.tpl === tpl);
    if (byTpl) return byTpl;
  }
  return null;
}

function formatTargetLocation(t, defaultLocalRoot = '/app/kuro-cache') {
  if (!t) return defaultLocalRoot;
  const cfg = t.config && typeof t.config === 'object' ? t.config : {};
  const proto = String(t.protocol || 'local').toLowerCase();
  if (proto === 'local') {
    return cfg.rootDir || cfg.baseDir || defaultLocalRoot;
  }
  if (proto === 'smb') {
    const host = String(cfg.host || '').trim() || '未配置主机';
    const port = cfg.port && Number(cfg.port) !== 445 ? `:${cfg.port}` : '';
    const share = String(cfg.share || '').trim().replace(/^\/+|\/+$/g, '');
    const sub = String(cfg.rootPath || cfg.subPath || '').trim().replace(/^\/+|\/+$/g, '');
    return `smb://${host}${port}${share ? `/${share}` : ''}${sub ? `/${sub}` : ''}`;
  }
  if (proto === 'openlist') {
    const base = String(cfg.baseUrl || cfg.endpoint || '').trim().replace(/\/+$/, '') || '未配置地址';
    const rp = String(cfg.rootPath || cfg.rootPrefix || '').trim();
    return rp ? `${base} · ${rp.startsWith('/') ? rp : `/${rp}`}` : base;
  }
  if (proto === 'webdav') {
    const base = String(cfg.baseUrl || cfg.endpoint || '').trim().replace(/\/+$/, '') || '未配置地址';
    const rp = String(cfg.rootPrefix || cfg.rootPath || '').trim().replace(/^\/+|\/+$/g, '');
    return rp ? `${base}/${rp}` : base;
  }
  if (proto === 's3') {
    const ep = String(cfg.endpoint || '').trim().replace(/\/+$/, '') || '未配置 Endpoint';
    const bucket = String(cfg.bucket || '').trim();
    const kp = String(cfg.keyPrefix || cfg.prefix || '').trim().replace(/^\/+|\/+$/g, '');
    return `${ep}${bucket ? ` / ${bucket}` : ''}${kp ? `/${kp}` : ''}`;
  }
  return cfg.uploadUrl || cfg.endpoint || '未配置地址';
}

function getTargetPreviewBase(t, fallbackRoot = '/app/kuro-cache') {
  if (!t || t.protocol === 'local') {
    const customDir = String(t?.config?.rootDir || t?.config?.baseDir || '').trim();
    return String(customDir || fallbackRoot || '/app/kuro-cache').replace(/[\\/]+$/, '');
  }
  const cfg = t.config && typeof t.config === 'object' ? t.config : {};
  const proto = String(t.protocol || '').toLowerCase();
  if (proto === 'smb') {
    const host = String(cfg.host || 'nas').trim();
    const share = String(cfg.share || 'share').trim().replace(/^\/+|\/+$/g, '');
    const sub = String(cfg.rootPath || '').trim().replace(/^\/+|\/+$/g, '');
    return `smb://${host}/${share}${sub ? `/${sub}` : ''}`;
  }
  if (proto === 'openlist') {
    const rp = String(cfg.rootPath || '/kuro-artifacts').trim().replace(/\/+$/, '');
    return rp.startsWith('/') ? rp : `/${rp}`;
  }
  if (proto === 'webdav') {
    const base = String(cfg.baseUrl || 'https://dav.example.com').trim().replace(/\/+$/, '');
    const rp = String(cfg.rootPrefix || cfg.rootPath || '').trim().replace(/^\/+|\/+$/g, '');
    return rp ? `${base}/${rp}` : base;
  }
  if (proto === 's3') {
    const bucket = String(cfg.bucket || 'kuro-artifacts').trim();
    const kp = String(cfg.keyPrefix || cfg.prefix || '').trim().replace(/^\/+|\/+$/g, '');
    return `s3://${bucket}${kp ? `/${kp}` : ''}`;
  }
  return String(fallbackRoot || '/app/kuro-cache').replace(/[\\/]+$/, '');
}

function renderPreviewPathExample(pathTemplate, target, fallbackRoot = '/app/kuro-cache') {
  const tpl = String(pathTemplate || DEFAULT_PATH_TEMPLATE).trim() || DEFAULT_PATH_TEMPLATE;
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const rel = tpl
    .replace(/\{role\}/g, '开发员')
    .replace(/\{room\}/g, '主助理')
    .replace(/\{category\}/g, 'html')
    .replace(/\{type\}/g, 'html')
    .replace(/\{YYYY-MM-DD\}/g, `${yyyy}-${mm}-${dd}`)
    .replace(/\{YYYY\}/g, yyyy)
    .replace(/\{MM\}/g, mm)
    .replace(/\{DD\}/g, dd)
    .replace(/\{title\}/g, '核心交互特性')
    .replace(/\{shortId\}/g, 'a1b2c3d4')
    .replace(/\{ext\}/g, 'md')
    .replace(/^\/+/, '');
  const base = getTargetPreviewBase(target, fallbackRoot);
  return `${base}/${rel}`;
}

function sanitizeArchiveName(name) {
  const cleaned = String(name || 'kuro-artifacts')
    .replace(/[\\/:*?"<>|#\r\n]+/g, '-')
    .replace(/\s+/g, '_')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 64);
  return cleaned || 'kuro-artifacts';
}

function extractFilenameFromDisposition(header, fallback) {
  const raw = String(header || '');
  const utf8Match = raw.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i);
  if (utf8Match) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^"|"$/g, ''));
    } catch {
      // fallback
    }
  }
  const basicMatch = raw.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/i);
  if (basicMatch) {
    return (basicMatch[1] || basicMatch[2] || '').trim();
  }
  return fallback;
}

function triggerDirectDownload(url, filename = '') {
  const a = document.createElement('a');
  a.href = url;
  if (filename) a.download = filename;
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export async function renderView(hostEl, ctx) {
  let destroyed = false;
  const unbindAvatarErr = bindAvatarImageFallback(hostEl);

  const initialRouteParams = ctx?.consumeRouteParams?.() || null;
  let activeTab = initialRouteParams?.tab === 'storage' ? 'storage' : 'vault';

  // File Explorer Vault State
  let loading = true;
  let loadError = '';
  let allArtifacts = [];
  let serverSearchItems = null; // used only if stats.total > allArtifacts.length and filterQ is active
  let stats = null;

  let nav = { kind: 'all', key: '', dateKey: '' }; // kind: all | pinned | roles | role | channels | channel
  let expandedTreeNodes = new Set(); // 'role:<key>' | 'channel:<key>'
  let mobileTreeOpen = false;

  let filterQ = '';
  let filterCategory = initialRouteParams?.category ? String(initialRouteParams.category) : 'all';
  let filterSort = 'newest'; // newest | name | largest
  let viewMode = 'table'; // table | grid

  let selectedIds = new Set();
  let batchBusy = false;
  let batchDeleteConfirmOpen = false;
  let zippingKey = ''; // '' | 'batch' | folder key

  let renamingId = '';
  let renamingDraft = '';
  let confirmDeleteId = '';
  let flashArtifactId = '';
  let flashTimer = null;
  let searchDebounceTimer = null;

  let pendingRouteArtifactId = initialRouteParams?.artifactId ? String(initialRouteParams.artifactId) : '';
  let pendingRouteRoleId = initialRouteParams?.roleId ? String(initialRouteParams.roleId) : '';
  let pendingRouteRoomId = initialRouteParams?.roomId ? String(initialRouteParams.roomId) : '';

  // Storage, Rules & Auto-Cleanup state
  let targets = [];
  let defaultLocalRoot = '/app/kuro-cache';
  let storageHealth = null;
  let rules = {
    defaultTargetId: 'target-local-default',
    mirrorTargetIds: [],
    archivePreset: DEFAULT_ARCHIVE_PRESET,
    pathTemplate: DEFAULT_PATH_TEMPLATE,
    previewPath: '',
    storageDisplayPath: '',
    autoArchiveGenerated: true,
    autoArchiveUploads: true,
    keepLocalMirror: true,
    retentionEnabled: true,
    retentionDays: 30,
    retentionProtectPinned: true,
    retentionDeleteMode: 'file_and_record',
    retentionLastRunAt: '',
    retentionLastSummary: '',
  };
  let deleteModeAllToken = 'file_and_record';
  let deleteModeFileOnlyToken = 'file_only';
  let rulesSaving = false;
  let mirrorTogglingId = '';
  let cleanupPreviewLoading = false;
  let cleanupPreview = null;
  let cleanupRunning = false;
  let cleanupConfirmOpen = false;
  let pendingScrollToCleanup = false;
  let testingTargetId = '';
  let confirmDeleteTargetId = '';
  let targetFormMode = ''; // '' | 'add' | 'edit'
  let targetFormEditingId = '';
  let targetFormBusy = false;
  let revealedSecrets = new Set();
  let targetDraft = createEmptyTargetDraft('smb');

  function createEmptyTargetDraft(protocol = 'smb') {
    return {
      name: '',
      protocol,
      enabled: true,
      isDefault: false,
      rootDir: '',
      host: '',
      share: '',
      port: '445',
      rootPath: '',
      domain: '',
      authMode: 'token',
      baseUrl: '',
      rootPrefix: '',
      username: '',
      password: '',
      bearerToken: '',
      endpoint: '',
      region: 'us-east-1',
      bucket: '',
      accessKeyId: '',
      secretAccessKey: '',
      keyPrefix: 'kuro-artifacts',
      forcePathStyle: true,
      uploadUrl: '',
      uploadMethod: 'PUT',
      authHeader: '',
      publicBaseUrl: '',
    };
  }

  function getStorageDisplayInfo() {
    const rawDisplay = String(
      rules.storageDisplayPath || storageHealth?.storageDisplayPath || storageHealth?.displayPath || ''
    ).trim();
    const containerRoot = String(storageHealth?.rootDir || defaultLocalRoot || '/app/kuro-cache').trim();
    if (rawDisplay && rawDisplay !== containerRoot) {
      const primary = /飞牛|NAS/i.test(rawDisplay) ? rawDisplay : `飞牛 NAS · ${rawDisplay}`;
      return { primary, rawPath: rawDisplay, containerRoot, hasDistinctMount: true };
    }
    return { primary: containerRoot, rawPath: containerRoot, containerRoot, hasDistinctMount: false };
  }

  function absorbRulesPayload(src, extra = {}) {
    if (!src || typeof src !== 'object') return;
    if (typeof extra.defaultLocalRoot === 'string' && extra.defaultLocalRoot.trim()) {
      defaultLocalRoot = extra.defaultLocalRoot.trim();
    } else if (typeof src.defaultLocalRoot === 'string' && src.defaultLocalRoot.trim()) {
      defaultLocalRoot = src.defaultLocalRoot.trim();
    } else if (typeof src.dataArtifactsRoot === 'string' && src.dataArtifactsRoot.trim()) {
      defaultLocalRoot = src.dataArtifactsRoot.trim();
    }
    if (extra.storageHealth && typeof extra.storageHealth === 'object') {
      storageHealth = extra.storageHealth;
    } else if (src.storageHealth && typeof src.storageHealth === 'object') {
      storageHealth = src.storageHealth;
    }
    if (src.retentionDeleteMode) {
      const m = String(src.retentionDeleteMode);
      if (isFileOnlyDeleteMode(m)) deleteModeFileOnlyToken = m;
      else deleteModeAllToken = m;
    }
    const nextPathTpl = String(src.pathTemplate || '').trim() || rules.pathTemplate || DEFAULT_PATH_TEMPLATE;
    const matchedPreset = resolveArchivePreset(src.archivePreset, nextPathTpl);
    const nextDefaultTargetId = src.defaultTargetId || rules.defaultTargetId || 'target-local-default';
    const rawMirrors = Array.isArray(src.mirrorTargetIds)
      ? src.mirrorTargetIds
      : Array.isArray(rules.mirrorTargetIds)
        ? rules.mirrorTargetIds
        : [];
    const cleanedMirrors = Array.from(
      new Set(rawMirrors.map((x) => String(x || '').trim()).filter((id) => id && id !== nextDefaultTargetId))
    );
    const nextRetentionDays =
      Number.isFinite(Number(src.retentionDays)) && Number(src.retentionDays) > 0
        ? Math.round(Number(src.retentionDays))
        : rules.retentionDays;
    const nextDisplayPath =
      typeof src.storageDisplayPath === 'string' && src.storageDisplayPath.trim()
        ? src.storageDisplayPath.trim()
        : typeof extra.storageDisplayPath === 'string' && extra.storageDisplayPath.trim()
          ? extra.storageDisplayPath.trim()
          : rules.storageDisplayPath;

    rules = {
      ...rules,
      defaultTargetId: nextDefaultTargetId,
      mirrorTargetIds: cleanedMirrors,
      archivePreset: matchedPreset ? matchedPreset.id : '',
      pathTemplate: nextPathTpl,
      previewPath: typeof src.previewPath === 'string' ? src.previewPath : rules.previewPath || '',
      storageDisplayPath: nextDisplayPath || '',
      autoArchiveGenerated:
        src.autoArchiveGenerated !== undefined ? Boolean(src.autoArchiveGenerated) : rules.autoArchiveGenerated,
      autoArchiveUploads:
        src.autoArchiveUploads !== undefined ? Boolean(src.autoArchiveUploads) : rules.autoArchiveUploads,
      keepLocalMirror:
        src.keepLocalMirror !== undefined ? Boolean(src.keepLocalMirror) : rules.keepLocalMirror,
      retentionEnabled:
        src.retentionEnabled !== undefined ? Boolean(src.retentionEnabled) : rules.retentionEnabled,
      retentionDays: nextRetentionDays,
      retentionProtectPinned:
        src.retentionProtectPinned !== undefined ? Boolean(src.retentionProtectPinned) : rules.retentionProtectPinned,
      retentionDeleteMode: src.retentionDeleteMode || rules.retentionDeleteMode,
      retentionLastRunAt: src.retentionLastRunAt ?? rules.retentionLastRunAt ?? '',
      retentionLastSummary: src.retentionLastSummary ?? rules.retentionLastSummary ?? '',
    };
  }

  function buildExplorerTree(items) {
    const roleItems = [];
    const channelItems = [];
    const pinnedItems = [];
    const roleMap = new Map();
    const channelMap = new Map();
    let totalBytes = 0;

    for (const art of items) {
      const bytes = Number(art.sizeBytes || 0);
      totalBytes += bytes;
      if (art.pinned) pinnedItems.push(art);

      const dateKey = getArtifactDateKey(art);
      const ts = Date.parse(art.createdAt || '') || 0;

      if (isChannelArtifact(art)) {
        channelItems.push(art);
        const key = getChannelGroupKey(art);
        if (!channelMap.has(key)) {
          channelMap.set(key, {
            key,
            roomId: art.roomId || '',
            title: resolveArtifactRoomLabel(art),
            disbanded: Boolean(art.roomDisbanded),
            count: 0,
            bytes: 0,
            latestTs: 0,
            items: [],
            dateMap: new Map(),
          });
        }
        const node = channelMap.get(key);
        node.count += 1;
        node.bytes += bytes;
        if (ts > node.latestTs) node.latestTs = ts;
        if (!art.roomDisbanded) node.disbanded = false;
        node.items.push(art);

        if (!node.dateMap.has(dateKey)) {
          node.dateMap.set(dateKey, { dateKey, count: 0, bytes: 0, items: [] });
        }
        const dNode = node.dateMap.get(dateKey);
        dNode.count += 1;
        dNode.bytes += bytes;
        dNode.items.push(art);
      } else {
        roleItems.push(art);
        const key = getRoleGroupKey(art);
        const roleObj = resolveRoleObj(art);
        if (!roleMap.has(key)) {
          roleMap.set(key, {
            key,
            roleId: art.roleId || '',
            roleObj,
            name: roleObj.name,
            isUpload: key === '__upload__',
            count: 0,
            bytes: 0,
            latestTs: 0,
            items: [],
            dateMap: new Map(),
          });
        }
        const node = roleMap.get(key);
        node.count += 1;
        node.bytes += bytes;
        if (ts > node.latestTs) node.latestTs = ts;
        if (!node.roleObj.avatar && roleObj.avatar) node.roleObj = roleObj;
        node.items.push(art);

        if (!node.dateMap.has(dateKey)) {
          node.dateMap.set(dateKey, { dateKey, count: 0, bytes: 0, items: [] });
        }
        const dNode = node.dateMap.get(dateKey);
        dNode.count += 1;
        dNode.bytes += bytes;
        dNode.items.push(art);
      }
    }

    const finalizeDates = (dateMap) =>
      Array.from(dateMap.values()).sort((a, b) => b.dateKey.localeCompare(a.dateKey));

    const roles = Array.from(roleMap.values())
      .map((n) => ({ ...n, dates: finalizeDates(n.dateMap) }))
      .sort((a, b) => {
        if (a.isUpload !== b.isUpload) return a.isUpload ? 1 : -1;
        if (b.count !== a.count) return b.count - a.count;
        return b.latestTs - a.latestTs;
      });

    const channels = Array.from(channelMap.values())
      .map((n) => ({ ...n, dates: finalizeDates(n.dateMap) }))
      .sort((a, b) => {
        if (a.disbanded !== b.disbanded) return a.disbanded ? 1 : -1;
        if (b.count !== a.count) return b.count - a.count;
        return b.latestTs - a.latestTs;
      });

    return {
      totalCount: items.length,
      totalBytes,
      pinnedCount: pinnedItems.length,
      pinnedItems,
      roleItems,
      channelItems,
      roles,
      channels,
      roleMap: new Map(roles.map((r) => [r.key, r])),
      channelMap: new Map(channels.map((c) => [c.key, c])),
    };
  }

  function applyPendingRouteNavigation(tree) {
    if (pendingRouteArtifactId) {
      const targetId = pendingRouteArtifactId;
      const art = allArtifacts.find((a) => a.id === targetId);
      pendingRouteArtifactId = '';
      if (art) {
        if (isChannelArtifact(art)) {
          const chKey = getChannelGroupKey(art);
          nav = { kind: 'channel', key: chKey, dateKey: '' };
          expandedTreeNodes.add(`channel:${chKey}`);
        } else {
          const rKey = getRoleGroupKey(art);
          nav = { kind: 'role', key: rKey, dateKey: '' };
          expandedTreeNodes.add(`role:${rKey}`);
        }
        triggerFlashHighlight(targetId);
        return;
      }
    }

    if (pendingRouteRoleId) {
      const rKey = pendingRouteRoleId;
      pendingRouteRoleId = '';
      if (tree.roleMap.has(rKey)) {
        nav = { kind: 'role', key: rKey, dateKey: '' };
        expandedTreeNodes.add(`role:${rKey}`);
      }
      return;
    }

    if (pendingRouteRoomId) {
      const rmId = pendingRouteRoomId;
      pendingRouteRoomId = '';
      if (tree.channelMap.has(rmId)) {
        nav = { kind: 'channel', key: rmId, dateKey: '' };
        expandedTreeNodes.add(`channel:${rmId}`);
      } else {
        const hit = allArtifacts.find((a) => a.roomId === rmId);
        if (hit && !isChannelArtifact(hit)) {
          const rKey = getRoleGroupKey(hit);
          nav = { kind: 'role', key: rKey, dateKey: '' };
          expandedTreeNodes.add(`role:${rKey}`);
        }
      }
    }
  }

  function triggerFlashHighlight(artId) {
    if (!artId) return;
    flashArtifactId = artId;
    if (flashTimer) clearTimeout(flashTimer);
    requestAnimationFrame(() => {
      const rowEl = hostEl.querySelector(`[data-fe-row-id="${CSS.escape(artId)}"]`);
      rowEl?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    flashTimer = setTimeout(() => {
      flashTimer = null;
      if (destroyed) return;
      flashArtifactId = '';
      const rowEl = hostEl.querySelector(`[data-fe-row-id="${CSS.escape(artId)}"]`);
      rowEl?.classList.remove('is-flash-highlight');
    }, 2400);
  }

  function setNav(nextNav) {
    nav = {
      kind: nextNav.kind || 'all',
      key: nextNav.key || '',
      dateKey: nextNav.dateKey || '',
    };
    if (nav.kind === 'role' && nav.key) expandedTreeNodes.add(`role:${nav.key}`);
    if (nav.kind === 'channel' && nav.key) expandedTreeNodes.add(`channel:${nav.key}`);
    selectedIds.clear();
    batchDeleteConfirmOpen = false;
    confirmDeleteId = '';
    renamingId = '';
    mobileTreeOpen = false;
    render({ preserveFocus: false });
  }

  function computeCurrentView(tree) {
    // Ensure nav still points to a valid node (e.g. after deleting last file in a date folder)
    if (nav.kind === 'role' && nav.key && !tree.roleMap.has(nav.key)) {
      nav = { kind: 'roles', key: '', dateKey: '' };
    } else if (nav.kind === 'channel' && nav.key && !tree.channelMap.has(nav.key)) {
      nav = { kind: 'channels', key: '', dateKey: '' };
    } else if (nav.dateKey) {
      const parent = nav.kind === 'role' ? tree.roleMap.get(nav.key) : nav.kind === 'channel' ? tree.channelMap.get(nav.key) : null;
      if (parent && !parent.dates.some((d) => d.dateKey === nav.dateKey)) {
        nav = { ...nav, dateKey: '' };
      }
    }

    const q = filterQ.trim().toLowerCase();
    const basePool = q && Array.isArray(serverSearchItems) ? serverSearchItems : allArtifacts;

    // 1. Scope files by current directory
    let scopedFiles = basePool;
    if (nav.kind === 'pinned') {
      scopedFiles = basePool.filter((a) => a.pinned);
    } else if (nav.kind === 'roles') {
      scopedFiles = basePool.filter((a) => !isChannelArtifact(a));
    } else if (nav.kind === 'role') {
      scopedFiles = basePool.filter(
        (a) => !isChannelArtifact(a) && getRoleGroupKey(a) === nav.key && (!nav.dateKey || getArtifactDateKey(a) === nav.dateKey)
      );
    } else if (nav.kind === 'channels') {
      scopedFiles = basePool.filter((a) => isChannelArtifact(a));
    } else if (nav.kind === 'channel') {
      scopedFiles = basePool.filter(
        (a) => isChannelArtifact(a) && getChannelGroupKey(a) === nav.key && (!nav.dateKey || getArtifactDateKey(a) === nav.dateKey)
      );
    }

    // 2. Category counts before applying category filter (after search if any)
    const searchedFiles = q
      ? scopedFiles.filter((a) => {
          const hay = [
            a.title,
            a.filename,
            a.roomTitle,
            a.roomName,
            a.roleName,
            a.storagePath,
            a.ext,
            a.excerpt,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return hay.includes(q);
        })
      : scopedFiles;

    const categoryCounts = { all: searchedFiles.length, html: 0, image: 0, report: 0, code: 0, config: 0, file: 0 };
    for (const a of searchedFiles) {
      const cat = effectiveCategoryFor(a);
      if (Object.prototype.hasOwnProperty.call(categoryCounts, cat)) {
        categoryCounts[cat] += 1;
      } else {
        categoryCounts.file += 1;
      }
    }

    // 3. Apply category filter
    const filteredFiles =
      filterCategory && filterCategory !== 'all'
        ? searchedFiles.filter((a) => effectiveCategoryFor(a) === filterCategory)
        : searchedFiles.slice();

    // 4. Sort
    filteredFiles.sort((a, b) => {
      if (filterSort === 'name') {
        return resolveDisplayFilename(a).localeCompare(resolveDisplayFilename(b), 'zh-CN', {
          numeric: true,
          sensitivity: 'base',
        });
      }
      if (filterSort === 'largest') {
        const diff = Number(b.sizeBytes || 0) - Number(a.sizeBytes || 0);
        if (diff !== 0) return diff;
      }
      return (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0);
    });

    // 5. Subfolders strip for parent directories (when not searching)
    const subfolders = [];
    if (!q) {
      if (nav.kind === 'all') {
        if (tree.roleItems.length > 0) {
          subfolders.push({
            id: 'folder:roles',
            kind: 'section',
            label: '角色产物',
            subMeta: `${tree.roles.length} 个角色`,
            count: tree.roleItems.length,
            bytes: tree.roleItems.reduce((s, a) => s + Number(a.sizeBytes || 0), 0),
            itemIds: tree.roleItems.map((a) => a.id),
            archiveName: '角色产物',
            targetNav: { kind: 'roles', key: '', dateKey: '' },
            iconType: 'roles',
          });
        }
        if (tree.channelItems.length > 0) {
          subfolders.push({
            id: 'folder:channels',
            kind: 'section',
            label: '频道产物',
            subMeta: `${tree.channels.length} 个频道`,
            count: tree.channelItems.length,
            bytes: tree.channelItems.reduce((s, a) => s + Number(a.sizeBytes || 0), 0),
            itemIds: tree.channelItems.map((a) => a.id),
            archiveName: '频道产物',
            targetNav: { kind: 'channels', key: '', dateKey: '' },
            iconType: 'channels',
          });
        }
      } else if (nav.kind === 'roles') {
        for (const r of tree.roles) {
          subfolders.push({
            id: `folder:role:${r.key}`,
            kind: 'role',
            label: r.name,
            subMeta: `${r.dates.length} 个日期`,
            roleObj: r.roleObj,
            count: r.count,
            bytes: r.bytes,
            itemIds: r.items.map((a) => a.id),
            archiveName: `${r.name}-产物`,
            targetNav: { kind: 'role', key: r.key, dateKey: '' },
          });
        }
      } else if (nav.kind === 'channels') {
        for (const ch of tree.channels) {
          subfolders.push({
            id: `folder:channel:${ch.key}`,
            kind: 'channel',
            label: `#${ch.title}`,
            subMeta: `${ch.dates.length} 个日期`,
            disbanded: ch.disbanded,
            count: ch.count,
            bytes: ch.bytes,
            itemIds: ch.items.map((a) => a.id),
            archiveName: `${ch.title}-产物`,
            targetNav: { kind: 'channel', key: ch.key, dateKey: '' },
          });
        }
      } else if (nav.kind === 'role' && !nav.dateKey) {
        const r = tree.roleMap.get(nav.key);
        if (r) {
          for (const d of r.dates) {
            subfolders.push({
              id: `folder:role:${r.key}:${d.dateKey}`,
              kind: 'date',
              label: d.dateKey,
              count: d.count,
              bytes: d.bytes,
              itemIds: d.items.map((a) => a.id),
              archiveName: `${r.name}-${d.dateKey}`,
              targetNav: { kind: 'role', key: r.key, dateKey: d.dateKey },
            });
          }
        }
      } else if (nav.kind === 'channel' && !nav.dateKey) {
        const ch = tree.channelMap.get(nav.key);
        if (ch) {
          for (const d of ch.dates) {
            subfolders.push({
              id: `folder:channel:${ch.key}:${d.dateKey}`,
              kind: 'date',
              label: d.dateKey,
              count: d.count,
              bytes: d.bytes,
              itemIds: d.items.map((a) => a.id),
              archiveName: `${ch.title}-${d.dateKey}`,
              targetNav: { kind: 'channel', key: ch.key, dateKey: d.dateKey },
            });
          }
        }
      }
    }

    // 6. Breadcrumb segments
    const breadcrumbs = [{ label: '全部产物', targetNav: { kind: 'all', key: '', dateKey: '' } }];
    if (nav.kind === 'pinned') {
      breadcrumbs.push({ label: '已收藏', targetNav: { kind: 'pinned', key: '', dateKey: '' } });
    } else if (nav.kind === 'roles' || nav.kind === 'role') {
      breadcrumbs.push({ label: '角色产物', targetNav: { kind: 'roles', key: '', dateKey: '' } });
      if (nav.kind === 'role') {
        const r = tree.roleMap.get(nav.key);
        breadcrumbs.push({
          label: r?.name || nav.key,
          targetNav: { kind: 'role', key: nav.key, dateKey: '' },
        });
        if (nav.dateKey) {
          breadcrumbs.push({
            label: nav.dateKey,
            targetNav: { kind: 'role', key: nav.key, dateKey: nav.dateKey },
          });
        }
      }
    } else if (nav.kind === 'channels' || nav.kind === 'channel') {
      breadcrumbs.push({ label: '频道产物', targetNav: { kind: 'channels', key: '', dateKey: '' } });
      if (nav.kind === 'channel') {
        const ch = tree.channelMap.get(nav.key);
        breadcrumbs.push({
          label: `#${ch?.title || nav.key}`,
          targetNav: { kind: 'channel', key: nav.key, dateKey: '' },
        });
        if (nav.dateKey) {
          breadcrumbs.push({
            label: nav.dateKey,
            targetNav: { kind: 'channel', key: nav.key, dateKey: nav.dateKey },
          });
        }
      }
    }

    return {
      files: filteredFiles,
      subfolders,
      breadcrumbs,
      categoryCounts,
    };
  }

  async function fetchVault({ silent = false } = {}) {
    if (!silent) {
      loading = true;
      loadError = '';
      render({ preserveFocus: false });
    }
    try {
      const data = await apiGet('/api/agent-chat/artifacts?includeDisbanded=1&sort=newest');
      if (destroyed) return;
      allArtifacts = Array.isArray(data?.items)
        ? data.items
        : Array.isArray(data?.artifacts)
          ? data.artifacts
          : [];
      stats = data?.stats || null;
      if (data?.rules) {
        absorbRulesPayload(data.rules, data);
      }

      // If route param targeted an artifact outside the initial list, fetch it directly once
      if (pendingRouteArtifactId && !allArtifacts.some((a) => a.id === pendingRouteArtifactId)) {
        try {
          const direct = await apiGet(`/api/agent-chat/artifacts/${encodeURIComponent(pendingRouteArtifactId)}`);
          if (!destroyed && direct?.artifact) {
            allArtifacts = [direct.artifact, ...allArtifacts];
          }
        } catch {
          // ignore
        }
      }

      // Prune stale selected IDs
      const existingSet = new Set(allArtifacts.map((a) => a.id));
      for (const sid of Array.from(selectedIds)) {
        if (!existingSet.has(sid)) selectedIds.delete(sid);
      }

      const tree = buildExplorerTree(allArtifacts);
      applyPendingRouteNavigation(tree);

      loading = false;
      loadError = '';
      render({ preserveFocus: silent });
    } catch (err) {
      if (destroyed) return;
      loading = false;
      loadError = err?.message || '加载产物库失败';
      render({ preserveFocus: false });
    }
  }

  async function runServerSearchIfNeeded() {
    const q = filterQ.trim();
    if (!q || !stats || Number(stats.total || 0) <= allArtifacts.length) {
      serverSearchItems = null;
      render({ preserveFocus: true });
      return;
    }
    try {
      const qs = new URLSearchParams({ includeDisbanded: '1', q, sort: 'newest' });
      const data = await apiGet(`/api/agent-chat/artifacts?${qs.toString()}`);
      if (destroyed) return;
      if (filterQ.trim() !== q) return;
      serverSearchItems = Array.isArray(data?.items)
        ? data.items
        : Array.isArray(data?.artifacts)
          ? data.artifacts
          : [];
      render({ preserveFocus: true });
    } catch {
      serverSearchItems = null;
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function downloadZipBatch(ids, archiveName, key = 'batch') {
    const uniqueIds = Array.from(new Set((ids || []).filter(Boolean)));
    if (!uniqueIds.length) {
      toast('请先选择要打包下载的文件', 'warn');
      return;
    }
    if (zippingKey) return;
    zippingKey = key;
    render({ preserveFocus: true });
    try {
      const safeName = sanitizeArchiveName(archiveName || 'kuro-artifacts');
      const res = await fetch('/api/agent-chat/artifacts/batch-download', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: uniqueIds, archiveName: safeName }),
      });
      if (!res.ok) {
        let msg = `打包下载失败 (${res.status})`;
        try {
          const ct = res.headers.get('content-type') || '';
          if (ct.includes('application/json')) {
            const errJson = await res.json();
            msg = errJson?.error || errJson?.message || msg;
          }
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      const blob = await res.blob();
      if (destroyed) return;
      const dlName = extractFilenameFromDisposition(
        res.headers.get('content-disposition'),
        `${safeName}.zip`
      );
      const blobUrl = URL.createObjectURL(blob);
      triggerDirectDownload(blobUrl, dlName);
      setTimeout(() => {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // ignore
        }
      }, 6000);
      toast(`已打包 ${uniqueIds.length} 个文件：${dlName}`, 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '打包下载失败', 'danger');
    } finally {
      zippingKey = '';
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function handleBatchPin(pinned) {
    const ids = Array.from(selectedIds);
    if (!ids.length || batchBusy) return;
    batchBusy = true;
    render({ preserveFocus: true });
    try {
      await apiPost('/api/agent-chat/artifacts/batch-pin', { ids, pinned: Boolean(pinned) });
      if (destroyed) return;
      const idSet = new Set(ids);
      allArtifacts = allArtifacts.map((a) => (idSet.has(a.id) ? { ...a, pinned: Boolean(pinned) } : a));
      if (Array.isArray(serverSearchItems)) {
        serverSearchItems = serverSearchItems.map((a) =>
          idSet.has(a.id) ? { ...a, pinned: Boolean(pinned) } : a
        );
      }
      toast(
        pinned ? `已批量收藏 ${ids.length} 个文件（自动清理时免删）` : `已取消 ${ids.length} 个文件的收藏`,
        'ok'
      );
      fetchVault({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '批量更新收藏状态失败', 'danger');
    } finally {
      batchBusy = false;
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function handleBatchDelete(keepFile) {
    const ids = Array.from(selectedIds);
    if (!ids.length || batchBusy) return;
    batchBusy = true;
    batchDeleteConfirmOpen = false;
    render({ preserveFocus: true });
    try {
      await apiPost('/api/agent-chat/artifacts/batch-delete', { ids, keepFile: Boolean(keepFile) });
      if (destroyed) return;
      const idSet = new Set(ids);
      allArtifacts = allArtifacts.filter((a) => !idSet.has(a.id));
      if (Array.isArray(serverSearchItems)) {
        serverSearchItems = serverSearchItems.filter((a) => !idSet.has(a.id));
      }
      selectedIds.clear();
      toast(
        keepFile
          ? `已移除 ${ids.length} 条产物索引（原文件保留）`
          : `已批量删除 ${ids.length} 个文件与记录`,
        'ok'
      );
      fetchVault({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '批量删除失败', 'danger');
    } finally {
      batchBusy = false;
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  function handlePrimaryFileAction(art) {
    if (!art) return;
    const contentUrl = art.previewUrl || `/api/agent-chat/artifacts/${encodeURIComponent(art.id)}/content`;
    const downloadUrl =
      art.downloadUrl || `${contentUrl}${contentUrl.includes('?') ? '&' : '?'}download=1`;
    if (isImageArtifact(art)) {
      openLightbox(contentUrl, resolveDisplayFilename(art), downloadUrl);
      return;
    }
    if (isHtmlOrSvgArtifact(art)) {
      // HTML / SVG open in a new tab so scripts stay sandboxed from the hub origin.
      const inlineUrl = `${contentUrl}${contentUrl.includes('?') ? '&' : '?'}inline=1`;
      window.open(inlineUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    // Everything else (Markdown, text, code, config, CSV, PDF, video, audio, Office) previews in-place.
    openUniversalArtifactPreviewModal(art);
  }

  function openLightbox(url, title = '图片预览', downloadUrl = '') {
    const dlUrl = downloadUrl || `${url}${url.includes('?') ? '&' : '?'}download=1`;
    openModal({
      title,
      width: 840,
      contentHtml: `
        <div class="ac-lightbox-wrap">
          <img class="ac-lightbox-img" src="${esc(url)}" alt="${esc(title)}" />
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
            <a class="ac-btn subtle sm" href="${esc(url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">${ART_ICONS.externalLink}<span>新标签查看</span></a>
            <a class="ac-btn primary sm" href="${esc(dlUrl)}" download style="text-decoration:none;">${ART_ICONS.download}<span>下载原图</span></a>
            <button type="button" class="ac-btn subtle sm" id="acLightboxClose">关闭</button>
          </div>
        </div>
      `,
      onMount(body, { close }) {
        body.querySelector('#acLightboxClose')?.addEventListener('click', () => close());
      },
    });
  }

  function renderExpiryBadge(a) {
    if (!a || !rules.retentionEnabled) return '';
    if (a.pinned && rules.retentionProtectPinned) return '';
    if (a.isExpired) {
      return `<span class="ac-art-exp-pill is-expired" title="已超过 ${rules.retentionDays} 天保留期">已到期</span>`;
    }
    if (typeof a.daysRemaining === 'number' && Number.isFinite(a.daysRemaining)) {
      const days = Math.max(0, Math.ceil(a.daysRemaining));
      if (days <= 7) {
        const cls = days <= 3 ? 'is-expired' : 'is-soon';
        return `<span class="ac-art-exp-pill ${cls}" title="距离自动清理约剩 ${days} 天">${days <= 0 ? '即将清理' : `剩余 ${days} 天`}</span>`;
      }
    }
    return '';
  }

  /* ===================== Storage & Cleanup Handlers ===================== */

  function renderSecretInput({ id, name, value = '', placeholder = '' }) {
    const rev = revealedSecrets.has(id);
    return `
      <div class="ac-secret-field">
        <input
          type="text"
          class="ac-input mono ac-secret-input ${rev ? 'is-revealed' : 'ac-secret-mask'}"
          id="${esc(id)}"
          name="${esc(name)}"
          value="${esc(value)}"
          placeholder="${esc(placeholder)}"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="off"
          spellcheck="false"
          data-lpignore="true"
          data-1p-ignore="true"
        />
        <button
          type="button"
          class="ac-secret-eye"
          data-art-toggle-secret="${esc(id)}"
          title="${rev ? '隐藏明文' : '显示明文'}"
          aria-label="${rev ? '隐藏明文' : '显示明文'}"
        >${rev ? ART_ICONS.eyeOff : ART_ICONS.eye}</button>
      </div>
    `;
  }

  async function fetchStorageAndRules() {
    try {
      const [tRes, rRes] = await Promise.all([
        apiGet('/api/agent-chat/storage-targets').catch(() => null),
        apiGet('/api/agent-chat/artifact-rules').catch(() => null),
      ]);
      if (destroyed) return;
      if (Array.isArray(tRes?.targets)) targets = tRes.targets;
      if (typeof tRes?.defaultLocalRoot === 'string' && tRes.defaultLocalRoot.trim()) {
        defaultLocalRoot = tRes.defaultLocalRoot.trim();
      }
      if (tRes?.storageHealth && typeof tRes.storageHealth === 'object') {
        storageHealth = tRes.storageHealth;
      }
      if (rRes && typeof rRes === 'object') {
        const src = rRes.rules && typeof rRes.rules === 'object' ? rRes.rules : rRes;
        absorbRulesPayload(src, rRes);
      }
      render({ preserveFocus: true });
      if (pendingScrollToCleanup && activeTab === 'storage') {
        pendingScrollToCleanup = false;
        requestAnimationFrame(() => {
          hostEl.querySelector('#acArtCleanupCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
    } catch {
      // ignore background fetch error
    }
  }

  function readRulesFromDom() {
    const defEl = hostEl.querySelector('#acRuleDefaultTarget');
    const tplEl = hostEl.querySelector('#acRulePathTpl');
    const genEl = hostEl.querySelector('#acRuleAutoGen');
    const upEl = hostEl.querySelector('#acRuleAutoUp');
    const mirEl = hostEl.querySelector('#acRuleKeepMirror');
    const retEnEl = hostEl.querySelector('#acRuleRetEnabled');
    const retDaysEl = hostEl.querySelector('#acRuleRetDays');
    const retPinEl = hostEl.querySelector('#acRuleRetProtectPinned');
    const retModeEl = hostEl.querySelector('#acRuleRetDeleteMode');

    const rawDays = Number(retDaysEl ? retDaysEl.value : rules.retentionDays ?? 30);
    const clampedDays = Number.isFinite(rawDays) ? Math.max(1, Math.min(3650, Math.round(rawDays))) : 30;

    const defaultTargetId = defEl?.value || rules.defaultTargetId || 'target-local-default';
    const pathTemplate = String(tplEl ? tplEl.value : rules.pathTemplate || DEFAULT_PATH_TEMPLATE).trim() || DEFAULT_PATH_TEMPLATE;
    const matchedPreset = resolveArchivePreset('', pathTemplate);
    const mirrorTargetIds = Array.from(
      new Set(
        (Array.isArray(rules.mirrorTargetIds) ? rules.mirrorTargetIds : [])
          .map((x) => String(x || '').trim())
          .filter((id) => id && id !== defaultTargetId)
      )
    );

    const payload = {
      defaultTargetId,
      mirrorTargetIds,
      pathTemplate,
      autoArchiveGenerated: genEl ? Boolean(genEl.checked) : rules.autoArchiveGenerated,
      autoArchiveUploads: upEl ? Boolean(upEl.checked) : rules.autoArchiveUploads,
      keepLocalMirror: mirEl ? Boolean(mirEl.checked) : rules.keepLocalMirror,
      retentionEnabled: retEnEl ? Boolean(retEnEl.checked) : rules.retentionEnabled,
      retentionDays: clampedDays,
      retentionProtectPinned: retPinEl ? Boolean(retPinEl.checked) : rules.retentionProtectPinned,
      retentionDeleteMode: retModeEl?.value || rules.retentionDeleteMode || deleteModeAllToken,
    };
    if (matchedPreset) {
      payload.archivePreset = matchedPreset.id;
    }
    return payload;
  }

  async function handleSaveRules(okToast = '存储与归档规则已保存并生效') {
    if (rulesSaving) return;
    const payload = readRulesFromDom();
    rulesSaving = true;
    render({ preserveFocus: true });
    try {
      const res = await apiPut('/api/agent-chat/artifact-rules', payload);
      if (destroyed) return;
      const src = res?.rules && typeof res.rules === 'object' ? res.rules : res || payload;
      absorbRulesPayload({ ...payload, ...src }, res || {});
      cleanupPreview = null;
      toast(okToast, 'ok');
      fetchVault({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '保存规则失败', 'danger');
    } finally {
      rulesSaving = false;
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function handleCleanupPreview() {
    if (cleanupPreviewLoading) return;
    cleanupPreviewLoading = true;
    cleanupConfirmOpen = false;
    render({ preserveFocus: true });
    try {
      const current = readRulesFromDom();
      const res = await apiPost('/api/agent-chat/artifacts/cleanup/preview', {
        retentionDays: current.retentionDays,
        protectPinned: current.retentionProtectPinned,
        deleteMode: current.retentionDeleteMode,
      });
      if (destroyed) return;
      cleanupPreview = {
        count: Number(res?.count ?? (Array.isArray(res?.items) ? res.items.length : 0)),
        totalBytes: Number(res?.totalBytes ?? 0),
        items: Array.isArray(res?.items) ? res.items : [],
      };
      if (cleanupPreview.count === 0) {
        toast('当前没有符合清理条件的过期产物', 'ok');
      }
    } catch (err) {
      if (!destroyed) toast(err?.message || '预演待清理清单失败', 'danger');
    } finally {
      cleanupPreviewLoading = false;
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function handleCleanupRun() {
    if (cleanupRunning) return;
    cleanupRunning = true;
    cleanupConfirmOpen = false;
    render({ preserveFocus: true });
    try {
      const current = readRulesFromDom();
      const res = await apiPost('/api/agent-chat/artifacts/cleanup/run', {
        retentionDays: current.retentionDays,
        protectPinned: current.retentionProtectPinned,
        deleteMode: current.retentionDeleteMode,
      });
      if (destroyed) return;
      const deletedCount = Number(res?.deletedCount ?? 0);
      const freedBytes = Number(res?.freedBytes ?? 0);
      const errCount = Array.isArray(res?.errors) ? res.errors.length : 0;
      if (res?.lastRunAt) rules.retentionLastRunAt = res.lastRunAt;
      if (res?.summary) rules.retentionLastSummary = res.summary;
      cleanupPreview = null;
      if (deletedCount > 0) {
        toast(
          `已清理 ${deletedCount} 件过期产物，释放 ${fmtBytes(freedBytes)}${errCount ? `（${errCount} 项异常）` : ''}`,
          errCount ? 'warn' : 'ok'
        );
      } else {
        toast('执行完成：当前无需清理的过期产物', 'ok');
      }
      await Promise.all([fetchVault({ silent: true }), fetchStorageAndRules()]);
    } catch (err) {
      if (!destroyed) toast(err?.message || '执行清理失败', 'danger');
    } finally {
      cleanupRunning = false;
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  function syncTargetDraftFromDom() {
    const map = [
      ['name', '#acTgName'],
      ['rootDir', '#acTgRootDir'],
      ['host', '#acTgSmbHost'],
      ['share', '#acTgSmbShare'],
      ['port', '#acTgSmbPort'],
      ['rootPath', '#acTgRootPath'],
      ['domain', '#acTgSmbDomain'],
      ['authMode', '#acTgOpenlistAuthMode'],
      ['baseUrl', '#acTgBaseUrl'],
      ['rootPrefix', '#acTgRootPrefix'],
      ['username', '#acTgUser'],
      ['password', '#acTgPassword'],
      ['bearerToken', '#acTgBearerToken'],
      ['endpoint', '#acTgEndpoint'],
      ['region', '#acTgRegion'],
      ['bucket', '#acTgBucket'],
      ['accessKeyId', '#acTgAccessKeyId'],
      ['secretAccessKey', '#acTgSecretAccessKey'],
      ['keyPrefix', '#acTgKeyPrefix'],
      ['uploadUrl', '#acTgUploadUrl'],
      ['uploadMethod', '#acTgUploadMethod'],
      ['authHeader', '#acTgAuthHeader'],
      ['publicBaseUrl', '#acTgPublicBaseUrl'],
    ];
    for (const [k, sel] of map) {
      const el = hostEl.querySelector(sel);
      if (el) targetDraft[k] = el.value;
    }
    const enEl = hostEl.querySelector('#acTgEnabled');
    const defEl = hostEl.querySelector('#acTgIsDefault');
    const psEl = hostEl.querySelector('#acTgPathStyle');
    if (enEl) targetDraft.enabled = Boolean(enEl.checked);
    if (defEl) targetDraft.isDefault = Boolean(defEl.checked);
    if (psEl) targetDraft.forcePathStyle = Boolean(psEl.checked);
  }

  async function handleSubmitTargetForm() {
    if (targetFormBusy) return;
    syncTargetDraftFromDom();
    const name = String(targetDraft.name || '').trim();
    const protocol = String(targetDraft.protocol || 'local').trim();
    if (!name) {
      toast('请填写存储目标名称', 'warn');
      return;
    }

    const config = {};
    if (protocol === 'local') {
      config.rootDir = String(targetDraft.rootDir || '').trim();
    } else if (protocol === 'smb') {
      config.host = String(targetDraft.host || '').trim();
      config.share = String(targetDraft.share || '').trim();
      const parsedPort = Number(targetDraft.port || 445);
      config.port = Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? Math.round(parsedPort) : 445;
      config.rootPath = String(targetDraft.rootPath || '').trim();
      config.username = String(targetDraft.username || '').trim();
      config.domain = String(targetDraft.domain || '').trim();
      if (String(targetDraft.password || '').trim()) {
        config.password = String(targetDraft.password).trim();
      }
      if (!config.host || !config.share) {
        toast('请填写 SMB 主机地址与共享名称', 'warn');
        return;
      }
    } else if (protocol === 'openlist') {
      config.baseUrl = String(targetDraft.baseUrl || '').trim();
      config.rootPath = String(targetDraft.rootPath || '').trim() || '/kuro-artifacts';
      const authMode = targetDraft.authMode === 'password' ? 'password' : 'token';
      config.authMode = authMode;
      if (authMode === 'token') {
        const tok = String(targetDraft.bearerToken || '').trim();
        if (tok) {
          config.bearerToken = tok;
          config.token = tok;
        }
        if (targetFormMode !== 'edit' && !tok) {
          toast('请填写 OpenList 访问令牌 (Token)', 'warn');
          return;
        }
      } else {
        config.username = String(targetDraft.username || '').trim();
        if (String(targetDraft.password || '').trim()) {
          config.password = String(targetDraft.password).trim();
        }
        if (!config.username) {
          toast('请填写 OpenList 用户名', 'warn');
          return;
        }
      }
      if (!config.baseUrl) {
        toast('请填写 OpenList 服务地址', 'warn');
        return;
      }
    } else if (protocol === 'webdav') {
      config.baseUrl = String(targetDraft.baseUrl || '').trim();
      config.username = String(targetDraft.username || '').trim();
      const rp = String(targetDraft.rootPrefix || '').trim();
      config.rootPrefix = rp;
      config.rootPath = rp;
      if (String(targetDraft.password || '').trim()) {
        config.password = String(targetDraft.password).trim();
      }
      if (String(targetDraft.bearerToken || '').trim()) {
        config.bearerToken = String(targetDraft.bearerToken).trim();
      }
      if (!config.baseUrl) {
        toast('请填写 WebDAV 服务地址', 'warn');
        return;
      }
    } else if (protocol === 's3') {
      config.endpoint = String(targetDraft.endpoint || '').trim();
      config.region = String(targetDraft.region || 'us-east-1').trim() || 'us-east-1';
      config.bucket = String(targetDraft.bucket || '').trim();
      config.accessKeyId = String(targetDraft.accessKeyId || '').trim();
      const kp = String(targetDraft.keyPrefix || '').trim();
      config.keyPrefix = kp;
      config.prefix = kp;
      config.forcePathStyle = Boolean(targetDraft.forcePathStyle);
      if (String(targetDraft.secretAccessKey || '').trim()) {
        config.secretAccessKey = String(targetDraft.secretAccessKey).trim();
      }
      if (!config.endpoint || !config.bucket) {
        toast('请填写 S3 Endpoint 与 Bucket 名称', 'warn');
        return;
      }
      if (targetFormMode !== 'edit' && (!config.accessKeyId || !config.secretAccessKey)) {
        toast('请填写 S3 Access Key ID 与 Secret Access Key', 'warn');
        return;
      }
    } else if (protocol === 'http') {
      config.uploadUrl = String(targetDraft.uploadUrl || '').trim();
      config.uploadMethod = String(targetDraft.uploadMethod || 'PUT').toUpperCase() === 'POST' ? 'POST' : 'PUT';
      const pubUrl = String(targetDraft.publicBaseUrl || '').trim();
      if (pubUrl) {
        config.publicBaseUrl = pubUrl;
        config.downloadUrlTemplate = pubUrl;
      }
      if (String(targetDraft.authHeader || '').trim()) {
        config.authHeader = String(targetDraft.authHeader).trim();
      }
      if (!config.uploadUrl) {
        toast('请填写 HTTP 上传地址 (uploadUrl)', 'warn');
        return;
      }
    }

    const payload = {
      name,
      protocol,
      enabled: Boolean(targetDraft.enabled),
      isDefault: Boolean(targetDraft.isDefault),
      config,
    };

    targetFormBusy = true;
    render({ preserveFocus: false });
    try {
      if (targetFormMode === 'edit' && targetFormEditingId) {
        await apiPut(`/api/agent-chat/storage-targets/${encodeURIComponent(targetFormEditingId)}`, payload);
        toast(`已更新存储目标「${name}」`, 'ok');
      } else {
        await apiPost('/api/agent-chat/storage-targets', payload);
        toast(`已新增存储目标「${name}」`, 'ok');
      }
      if (destroyed) return;
      targetFormMode = '';
      targetFormEditingId = '';
      targetDraft = createEmptyTargetDraft('smb');
      await fetchStorageAndRules();
    } catch (err) {
      if (!destroyed) toast(err?.message || '保存存储目标失败', 'danger');
    } finally {
      targetFormBusy = false;
      if (!destroyed) render({ preserveFocus: false });
    }
  }

  async function handleTestTarget(id) {
    if (!id || testingTargetId) return;
    testingTargetId = id;
    render({ preserveFocus: true });
    try {
      const res = await apiPost(`/api/agent-chat/storage-targets/${encodeURIComponent(id)}/test`, {});
      if (destroyed) return;
      const inner = res?.result && typeof res.result === 'object' ? res.result : null;
      const testOk = inner ? Boolean(inner.ok) : Boolean(res?.ok);
      const latencyMs = inner?.latencyMs ?? res?.latencyMs ?? 0;
      const message = inner?.message ?? res?.message ?? res?.error ?? (testOk ? '协议可写' : '连接测试失败');
      const nowIso = new Date().toISOString();
      targets = targets.map((t) =>
        t.id === id
          ? {
              ...t,
              ...(res?.target && typeof res.target === 'object' ? res.target : {}),
              lastTestStatus: testOk ? 'ok' : 'error',
              lastTestMessage: message,
              lastTestedAt: res?.target?.lastTestedAt || nowIso,
            }
          : t
      );
      toast(testOk ? `连通成功（${latencyMs}ms）· ${message}` : message || '连接测试失败', testOk ? 'ok' : 'warn');
    } catch (err) {
      if (!destroyed) {
        const msg = err?.message || '测试连接失败';
        targets = targets.map((t) =>
          t.id === id
            ? { ...t, lastTestStatus: 'error', lastTestMessage: msg, lastTestedAt: new Date().toISOString() }
            : t
        );
        toast(msg, 'danger');
      }
    } finally {
      testingTargetId = '';
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function handleSetDefaultTarget(id) {
    if (!id) return;
    try {
      const cur = readRulesFromDom();
      const nextMirrors = cur.mirrorTargetIds.filter((mid) => mid !== id);
      const payload = { ...cur, defaultTargetId: id, mirrorTargetIds: nextMirrors };
      const res = await apiPut('/api/agent-chat/artifact-rules', payload);
      if (destroyed) return;
      const src = res?.rules && typeof res.rules === 'object' ? res.rules : payload;
      absorbRulesPayload({ ...payload, ...src, defaultTargetId: id }, res || {});
      toast('已设为主存储目标', 'ok');
      await fetchStorageAndRules();
    } catch (err) {
      if (!destroyed) toast(err?.message || '设置主存储失败', 'danger');
    }
  }

  async function handleToggleMirrorTarget(id) {
    if (!id || mirrorTogglingId || id === rules.defaultTargetId) return;
    mirrorTogglingId = id;
    render({ preserveFocus: true });
    try {
      const cur = readRulesFromDom();
      const exists = cur.mirrorTargetIds.includes(id);
      const nextMirrors = exists
        ? cur.mirrorTargetIds.filter((mid) => mid !== id)
        : [...cur.mirrorTargetIds, id];
      const payload = { ...cur, mirrorTargetIds: nextMirrors };
      const res = await apiPut('/api/agent-chat/artifact-rules', payload);
      if (destroyed) return;
      const src = res?.rules && typeof res.rules === 'object' ? res.rules : payload;
      absorbRulesPayload({ ...payload, ...src, mirrorTargetIds: nextMirrors }, res || {});
      toast(exists ? '已移出异步备份镜像' : '已加入异步备份镜像', 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '更新备份镜像失败', 'danger');
    } finally {
      mirrorTogglingId = '';
      if (!destroyed) render({ preserveFocus: true });
    }
  }

  async function handleDeleteTarget(id) {
    if (!id || id === 'target-local-default' || id === 'local-default') return;
    try {
      await apiDelete(`/api/agent-chat/storage-targets/${encodeURIComponent(id)}`);
      if (destroyed) return;
      confirmDeleteTargetId = '';
      rules.mirrorTargetIds = rules.mirrorTargetIds.filter((mid) => mid !== id);
      toast('已删除外置存储目标', 'ok');
      await fetchStorageAndRules();
    } catch (err) {
      if (!destroyed) toast(err?.message || '删除存储目标失败', 'danger');
    }
  }

  /* ===================== Render: File Explorer Vault Tab ===================== */

  function renderTreeSidebar(tree) {
    const isAllActive = nav.kind === 'all';
    const isPinnedActive = nav.kind === 'pinned';
    const isRolesRootActive = nav.kind === 'roles';
    const isChannelsRootActive = nav.kind === 'channels';

    const roleNodesHtml = tree.roles.length
      ? tree.roles
          .map((r) => {
            const nodeId = `role:${r.key}`;
            const isExpanded = expandedTreeNodes.has(nodeId);
            const isRoleActive = nav.kind === 'role' && nav.key === r.key && !nav.dateKey;
            const hasActiveChild = nav.kind === 'role' && nav.key === r.key && Boolean(nav.dateKey);
            return `
              <div class="ac-fe-tree-branch">
                <div class="ac-fe-tree-row ${isRoleActive ? 'active' : ''} ${hasActiveChild ? 'has-active-child' : ''}">
                  <button
                    type="button"
                    class="ac-fe-tree-chev"
                    data-fe-tree-toggle="${esc(nodeId)}"
                    aria-label="${isExpanded ? '收起日期子目录' : '展开日期子目录'}"
                    title="${isExpanded ? '收起' : '展开'}"
                  >${isExpanded ? ART_ICONS.chevronDown : ART_ICONS.chevronRight}</button>
                  <button
                    type="button"
                    class="ac-fe-tree-btn"
                    data-fe-nav-kind="role"
                    data-fe-nav-key="${esc(r.key)}"
                    data-fe-nav-date=""
                    title="${esc(r.name)} (${r.count} 个文件 · ${esc(fmtBytes(r.bytes))})"
                  >
                    <span class="ac-fe-tree-av">${renderRoleAvatar(r.roleObj, 'xs')}</span>
                    <span class="ac-fe-tree-lbl">${esc(r.name)}</span>
                    <span class="ac-fe-tree-cnt mono">${r.count}</span>
                  </button>
                </div>
                ${
                  isExpanded && r.dates.length
                    ? `
                  <div class="ac-fe-tree-children">
                    ${r.dates
                      .map((d) => {
                        const isDateActive = nav.kind === 'role' && nav.key === r.key && nav.dateKey === d.dateKey;
                        return `
                          <button
                            type="button"
                            class="ac-fe-tree-date-btn ${isDateActive ? 'active' : ''}"
                            data-fe-nav-kind="role"
                            data-fe-nav-key="${esc(r.key)}"
                            data-fe-nav-date="${esc(d.dateKey)}"
                            title="${esc(r.name)} / ${esc(d.dateKey)} (${d.count} 个文件 · ${esc(fmtBytes(d.bytes))})"
                          >
                            <span class="ac-fe-tree-date-ic">${ART_ICONS.folder}</span>
                            <span class="ac-fe-tree-lbl mono">${esc(d.dateKey)}</span>
                            <span class="ac-fe-tree-cnt mono">${d.count}</span>
                          </button>
                        `;
                      })
                      .join('')}
                  </div>
                `
                    : ''
                }
              </div>
            `;
          })
          .join('')
      : `<div class="ac-fe-tree-empty">暂无角色产物</div>`;

    const channelNodesHtml = tree.channels.length
      ? tree.channels
          .map((ch) => {
            const nodeId = `channel:${ch.key}`;
            const isExpanded = expandedTreeNodes.has(nodeId);
            const isChActive = nav.kind === 'channel' && nav.key === ch.key && !nav.dateKey;
            const hasActiveChild = nav.kind === 'channel' && nav.key === ch.key && Boolean(nav.dateKey);
            return `
              <div class="ac-fe-tree-branch">
                <div class="ac-fe-tree-row ${isChActive ? 'active' : ''} ${hasActiveChild ? 'has-active-child' : ''}">
                  <button
                    type="button"
                    class="ac-fe-tree-chev"
                    data-fe-tree-toggle="${esc(nodeId)}"
                    aria-label="${isExpanded ? '收起日期子目录' : '展开日期子目录'}"
                    title="${isExpanded ? '收起' : '展开'}"
                  >${isExpanded ? ART_ICONS.chevronDown : ART_ICONS.chevronRight}</button>
                  <button
                    type="button"
                    class="ac-fe-tree-btn ${ch.disbanded ? 'is-disbanded' : ''}"
                    data-fe-nav-kind="channel"
                    data-fe-nav-key="${esc(ch.key)}"
                    data-fe-nav-date=""
                    title="#${esc(ch.title)}${ch.disbanded ? '（已解散）' : ''} (${ch.count} 个文件 · ${esc(fmtBytes(ch.bytes))})"
                  >
                    <span class="ac-fe-tree-hash">${ART_ICONS.hash}</span>
                    <span class="ac-fe-tree-lbl">${esc(ch.title)}</span>
                    ${ch.disbanded ? `<span class="ac-fe-disbanded-pill">已解散</span>` : ''}
                    <span class="ac-fe-tree-cnt mono">${ch.count}</span>
                  </button>
                </div>
                ${
                  isExpanded && ch.dates.length
                    ? `
                  <div class="ac-fe-tree-children">
                    ${ch.dates
                      .map((d) => {
                        const isDateActive =
                          nav.kind === 'channel' && nav.key === ch.key && nav.dateKey === d.dateKey;
                        return `
                          <button
                            type="button"
                            class="ac-fe-tree-date-btn ${isDateActive ? 'active' : ''}"
                            data-fe-nav-kind="channel"
                            data-fe-nav-key="${esc(ch.key)}"
                            data-fe-nav-date="${esc(d.dateKey)}"
                            title="#${esc(ch.title)} / ${esc(d.dateKey)} (${d.count} 个文件 · ${esc(fmtBytes(d.bytes))})"
                          >
                            <span class="ac-fe-tree-date-ic">${ART_ICONS.folder}</span>
                            <span class="ac-fe-tree-lbl mono">${esc(d.dateKey)}</span>
                            <span class="ac-fe-tree-cnt mono">${d.count}</span>
                          </button>
                        `;
                      })
                      .join('')}
                  </div>
                `
                    : ''
                }
              </div>
            `;
          })
          .join('')
      : `<div class="ac-fe-tree-empty">暂无频道产物</div>`;

    return `
      <aside class="ac-pane ac-fe-sidebar ${mobileTreeOpen ? 'is-mobile-open' : ''}" aria-label="产物目录树">
        <div class="ac-fe-sidebar-scroll" id="acFeTreeScroll">
          <div class="ac-fe-quick-group">
            <button
              type="button"
              class="ac-fe-quick-btn ${isAllActive ? 'active' : ''}"
              data-fe-nav-kind="all"
              data-fe-nav-key=""
              data-fe-nav-date=""
            >
              <span class="ac-fe-quick-ic is-blue">${ART_ICONS.package}</span>
              <span class="ac-fe-tree-lbl">全部产物</span>
              <span class="ac-fe-tree-cnt mono">${tree.totalCount}</span>
            </button>
            <button
              type="button"
              class="ac-fe-quick-btn ${isPinnedActive ? 'active' : ''}"
              data-fe-nav-kind="pinned"
              data-fe-nav-key=""
              data-fe-nav-date=""
              title="已收藏产物在自动清理时永久保留"
            >
              <span class="ac-fe-quick-ic is-amber">${ART_ICONS.starFilled}</span>
              <span class="ac-fe-tree-lbl">已收藏</span>
              <span class="ac-fe-tree-cnt mono">${tree.pinnedCount}</span>
            </button>
          </div>

          <div class="ac-fe-tree-section">
            <button
              type="button"
              class="ac-fe-sec-head ${isRolesRootActive ? 'active' : ''}"
              data-fe-nav-kind="roles"
              data-fe-nav-key=""
              data-fe-nav-date=""
            >
              <span class="ac-fe-sec-title">${ART_ICONS.users}<span>角色产物</span></span>
              <span class="ac-fe-tree-cnt mono">${tree.roleItems.length}</span>
            </button>
            <div class="ac-fe-sec-list">
              ${roleNodesHtml}
            </div>
          </div>

          <div class="ac-fe-tree-section">
            <button
              type="button"
              class="ac-fe-sec-head ${isChannelsRootActive ? 'active' : ''}"
              data-fe-nav-kind="channels"
              data-fe-nav-key=""
              data-fe-nav-date=""
            >
              <span class="ac-fe-sec-title">${ART_ICONS.hash}<span>频道产物</span></span>
              <span class="ac-fe-tree-cnt mono">${tree.channelItems.length}</span>
            </button>
            <div class="ac-fe-sec-list">
              ${channelNodesHtml}
            </div>
          </div>
        </div>
      </aside>
    `;
  }

  function renderSubfoldersStrip(subfolders) {
    if (!subfolders.length) return '';
    return `
      <div class="ac-fe-folders-block">
        <div class="ac-fe-section-label">
          <span>子文件夹</span>
          <span class="mono">${subfolders.length}</span>
        </div>
        <div class="ac-fe-folders-grid">
          ${subfolders
            .map((f) => {
              const isZipping = zippingKey === f.id;
              let iconHtml = `<span class="ac-fe-folder-ic is-amber">${ART_ICONS.folderFilled}</span>`;
              if (f.kind === 'role' && f.roleObj) {
                iconHtml = `<span class="ac-fe-folder-av">${renderRoleAvatar(f.roleObj, 'sm')}</span>`;
              } else if (f.kind === 'channel') {
                iconHtml = `<span class="ac-fe-folder-ic is-indigo">${ART_ICONS.hash}</span>`;
              } else if (f.kind === 'section' && f.iconType === 'roles') {
                iconHtml = `<span class="ac-fe-folder-ic is-blue">${ART_ICONS.users}</span>`;
              } else if (f.kind === 'section' && f.iconType === 'channels') {
                iconHtml = `<span class="ac-fe-folder-ic is-indigo">${ART_ICONS.hash}</span>`;
              }
              return `
                <div class="ac-fe-folder-card" data-fe-folder-enter="${esc(f.id)}">
                  <button
                    type="button"
                    class="ac-fe-folder-main"
                    data-fe-nav-kind="${esc(f.targetNav.kind)}"
                    data-fe-nav-key="${esc(f.targetNav.key)}"
                    data-fe-nav-date="${esc(f.targetNav.dateKey)}"
                    title="进入文件夹：${esc(f.label)}"
                  >
                    ${iconHtml}
                    <div class="ac-fe-folder-info">
                      <div class="ac-fe-folder-name-row">
                        <span class="ac-fe-folder-name ${f.kind === 'date' ? 'mono' : ''}">${esc(f.label)}</span>
                        ${f.disbanded ? `<span class="ac-fe-disbanded-pill">已解散</span>` : ''}
                      </div>
                      <div class="ac-fe-folder-meta mono">
                        <span>${f.count} 个文件</span>
                        <span>·</span>
                        <span>${esc(fmtBytes(f.bytes))}</span>
                        ${f.subMeta ? `<span>· ${esc(f.subMeta)}</span>` : ''}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    class="ac-btn subtle sm ac-fe-folder-zip-btn"
                    data-fe-folder-zip="${esc(f.id)}"
                    title="打包下载该文件夹内全部 ${f.count} 个文件 (.zip)"
                    ${isZipping ? 'disabled' : ''}
                  >
                    ${ART_ICONS.archive}
                    <span>${isZipping ? '打包中…' : '.zip'}</span>
                  </button>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  function renderBatchBar(visibleFiles) {
    if (selectedIds.size === 0) return '';
    const allById = new Map(allArtifacts.map((a) => [a.id, a]));
    if (Array.isArray(serverSearchItems)) {
      for (const a of serverSearchItems) allById.set(a.id, a);
    }
    let totalSelBytes = 0;
    let pinnedSelCount = 0;
    for (const id of selectedIds) {
      const a = allById.get(id);
      if (!a) continue;
      totalSelBytes += Number(a.sizeBytes || 0);
      if (a.pinned) pinnedSelCount += 1;
    }
    const selCount = selectedIds.size;
    const allPinned = pinnedSelCount === selCount;
    const nonePinned = pinnedSelCount === 0;
    const isZipping = zippingKey === 'batch';

    return `
      <div class="ac-fe-batch-bar" role="region" aria-label="批量操作栏">
        <div class="ac-fe-batch-info">
          <span class="ac-fe-batch-count">已选 <strong>${selCount}</strong> 个文件</span>
          <span class="ac-fe-batch-size mono">共 ${esc(fmtBytes(totalSelBytes))}</span>
        </div>
        <div class="ac-fe-batch-actions">
          <button
            type="button"
            class="ac-btn primary sm"
            id="acFeBatchZip"
            ${isZipping || batchBusy ? 'disabled' : ''}
          >
            ${ART_ICONS.archive}
            <span>${isZipping ? '正在打包…' : '打包下载 .zip'}</span>
          </button>
          ${
            !allPinned
              ? `<button type="button" class="ac-btn subtle sm" id="acFeBatchPin" ${batchBusy ? 'disabled' : ''}>${ART_ICONS.starFilled}<span>批量收藏</span></button>`
              : ''
          }
          ${
            !nonePinned
              ? `<button type="button" class="ac-btn subtle sm" id="acFeBatchUnpin" ${batchBusy ? 'disabled' : ''}>${ART_ICONS.star}<span>取消收藏</span></button>`
              : ''
          }
          ${
            batchDeleteConfirmOpen
              ? `
            <span class="ac-gw-del-confirm">
              <button type="button" class="ac-btn danger sm" data-fe-batch-del-confirm="0" ${batchBusy ? 'disabled' : ''}>删文件+记录 (${selCount})</button>
              <button type="button" class="ac-btn subtle sm" data-fe-batch-del-confirm="1" ${batchBusy ? 'disabled' : ''}>仅删索引</button>
              <button type="button" class="ac-btn subtle sm" id="acFeBatchDelCancel">取消</button>
            </span>
          `
              : `<button type="button" class="ac-btn danger sm" id="acFeBatchDelAsk" ${batchBusy ? 'disabled' : ''}>${ART_ICONS.trash}<span>批量删除</span></button>`
          }
          <button type="button" class="ac-btn subtle sm" id="acFeBatchClear">取消全选</button>
        </div>
      </div>
    `;
  }

  function renderFileNameCell(a) {
    const cMeta = categoryMetaFor(a);
    const isImg = isImageArtifact(a);
    const isHtml = isHtmlOrSvgArtifact(a);
    const contentUrl = a.previewUrl || `/api/agent-chat/artifacts/${encodeURIComponent(a.id)}/content`;
    const displayName = resolveDisplayFilename(a);
    const isRenaming = renamingId === a.id;
    const expiryHtml = renderExpiryBadge(a);

    const visualHtml = isImg
      ? `<button type="button" class="ac-fe-thumb-btn" data-fe-open="${esc(a.id)}" title="点击放大查看图片"><img class="ac-fe-thumb-img" src="${esc(contentUrl)}" alt="${esc(displayName)}" loading="lazy" /></button>`
      : `<button type="button" class="ac-fe-file-ic is-${esc(cMeta.tone)}" data-fe-open="${esc(a.id)}" title="${isHtml ? '新标签打开渲染页面' : '点击直接下载'}">${cMeta.icon}</button>`;

    if (isRenaming) {
      return `
        <div class="ac-fe-name-cell">
          ${visualHtml}
          <div class="ac-fe-rename-inline">
            <input
              type="text"
              class="ac-input ac-fe-rename-input"
              id="acArtRenameInput"
              value="${esc(renamingDraft)}"
              maxlength="120"
              aria-label="重命名文件"
            />
            <button type="button" class="ac-btn primary sm ac-fe-icon-btn" id="acBtnArtRenameSave" title="保存 (Enter)">${ART_ICONS.check}</button>
            <button type="button" class="ac-btn subtle sm ac-fe-icon-btn" id="acBtnArtRenameCancel" title="取消 (Esc)">${ART_ICONS.x}</button>
          </div>
        </div>
      `;
    }

    const actionHint = isImg ? '点击查看大图' : isHtml ? '新标签打开渲染页面' : '点击直接下载文件';
    return `
      <div class="ac-fe-name-cell">
        ${visualHtml}
        <div class="ac-fe-name-meta">
          <div class="ac-fe-name-row">
            <button
              type="button"
              class="ac-fe-name-link"
              data-fe-open="${esc(a.id)}"
              title="${esc(displayName)} · ${actionHint}"
            >${esc(displayName)}</button>
            ${a.pinned ? `<span class="ac-art-star" title="已收藏（自动清理免删）">${ART_ICONS.starFilled}</span>` : ''}
            ${expiryHtml}
          </div>
          ${
            a.filename && a.filename !== displayName
              ? `<div class="ac-fe-name-sub mono" title="${esc(a.storagePath || a.filename)}">${esc(a.filename)}</div>`
              : ''
          }
        </div>
      </div>
    `;
  }

  function renderFileTable(files) {
    const allChecked = files.length > 0 && files.every((a) => selectedIds.has(a.id));
    const someChecked = !allChecked && files.some((a) => selectedIds.has(a.id));

    return `
      <div class="ac-fe-table-wrap">
        <table class="ac-fe-table">
          <thead>
            <tr>
              <th class="ac-fe-col-chk">
                <input
                  type="checkbox"
                  class="ac-fe-chk"
                  id="acFeSelectAll"
                  aria-label="全选当前列表文件"
                  ${allChecked ? 'checked' : ''}
                  data-indeterminate="${someChecked ? '1' : '0'}"
                />
              </th>
              <th class="ac-fe-col-name">文件名称</th>
              <th class="ac-fe-col-source">来源归属</th>
              <th class="ac-fe-col-type">类型</th>
              <th class="ac-fe-col-size">大小</th>
              <th class="ac-fe-col-time">时间</th>
              <th class="ac-fe-col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            ${files
              .map((a) => {
                const isSel = selectedIds.has(a.id);
                const isFlash = flashArtifactId === a.id;
                const isDel = confirmDeleteId === a.id;
                const cMeta = categoryMetaFor(a);
                const roleObj = resolveRoleObj(a);
                const contentUrl =
                  a.previewUrl || `/api/agent-chat/artifacts/${encodeURIComponent(a.id)}/content`;
                const downloadUrl =
                  a.downloadUrl || `${contentUrl}${contentUrl.includes('?') ? '&' : '?'}download=1`;
                const canJumpRoom = Boolean(a.roomId && !a.roomDisbanded);

                return `
                  <tr
                    class="ac-fe-row ${isSel ? 'is-selected' : ''} ${isFlash ? 'is-flash-highlight' : ''}"
                    data-fe-row-id="${esc(a.id)}"
                  >
                    <td class="ac-fe-col-chk">
                      <input
                        type="checkbox"
                        class="ac-fe-chk"
                        data-fe-chk="${esc(a.id)}"
                        aria-label="选择 ${esc(resolveDisplayFilename(a))}"
                        ${isSel ? 'checked' : ''}
                      />
                    </td>
                    <td class="ac-fe-col-name">${renderFileNameCell(a)}</td>
                    <td class="ac-fe-col-source">
                      <div class="ac-fe-source-cell">
                        <span class="ac-art-role-pill" title="产出角色：${esc(roleObj.name)}">
                          ${renderRoleAvatar(roleObj, 'xs')}
                          <span>${esc(roleObj.name)}</span>
                        </span>
                        ${renderRoomPillCompact(a)}
                      </div>
                    </td>
                    <td class="ac-fe-col-type">
                      <span class="ac-art-cat-tag is-${esc(cMeta.tone)}">${esc(cMeta.label)}</span>
                    </td>
                    <td class="ac-fe-col-size mono">${esc(fmtBytes(a.sizeBytes))}</td>
                    <td class="ac-fe-col-time mono" title="${esc(fmtTimeFull(a.createdAt))}">${esc(fmtTimeShort(a.createdAt))}</td>
                    <td class="ac-fe-col-actions">
                      ${
                        isDel
                          ? `
                        <div class="ac-fe-row-actions is-confirming">
                          <button type="button" class="ac-btn danger sm" data-art-del-confirm="${esc(a.id)}" data-keep-file="0">删文件+记录</button>
                          <button type="button" class="ac-btn subtle sm" data-art-del-confirm="${esc(a.id)}" data-keep-file="1">仅删索引</button>
                          <button type="button" class="ac-btn subtle sm" data-art-del-cancel="1">取消</button>
                        </div>
                      `
                          : `
                        <div class="ac-fe-row-actions">
                          <a class="ac-btn subtle sm ac-fe-act-btn" href="${esc(downloadUrl)}" download="${esc(a.filename || resolveDisplayFilename(a))}" title="直接下载文件">${ART_ICONS.download}<span>下载</span></a>
                          ${
                            canJumpRoom
                              ? `<button type="button" class="ac-btn subtle sm ac-fe-act-btn" data-art-jump-room="${esc(a.roomId)}" data-art-jump-msg="${esc(a.messageId || '')}" title="跳转到原对话定位该消息"><span>原对话 ↗</span></button>`
                              : `<button type="button" class="ac-btn subtle sm ac-fe-act-btn is-disabled-muted" disabled title="${a.roomDisbanded ? '原频道已解散，无法跳转' : '未关联对话'}"><span>原对话 ↗</span></button>`
                          }
                          <button
                            type="button"
                            class="ac-btn ${a.pinned ? 'warn' : 'subtle'} sm ac-fe-icon-btn"
                            data-art-pin="${esc(a.id)}"
                            data-next-pin="${a.pinned ? '0' : '1'}"
                            title="${a.pinned ? '取消收藏' : '收藏（永久保留，免 30 天清理）'}"
                            aria-label="${a.pinned ? '取消收藏' : '收藏'}"
                          >${a.pinned ? ART_ICONS.starFilled : ART_ICONS.star}</button>
                          <button
                            type="button"
                            class="ac-btn subtle sm ac-fe-icon-btn"
                            data-art-rename-start="${esc(a.id)}"
                            data-cur-title="${esc(a.title || a.filename || '')}"
                            title="重命名"
                            aria-label="重命名"
                          >${ART_ICONS.edit}</button>
                          <button
                            type="button"
                            class="ac-btn subtle sm ac-fe-icon-btn ac-fe-del-ic"
                            data-art-del-ask="${esc(a.id)}"
                            title="删除"
                            aria-label="删除"
                          >${ART_ICONS.trash}</button>
                        </div>
                      `
                      }
                    </td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  function renderFileGrid(files) {
    const allChecked = files.length > 0 && files.every((a) => selectedIds.has(a.id));
    return `
      <div class="ac-fe-grid-head">
        <label class="ac-fe-grid-selall">
          <input type="checkbox" class="ac-fe-chk" id="acFeSelectAll" ${allChecked ? 'checked' : ''} />
          <span>全选当前 ${files.length} 个文件</span>
        </label>
      </div>
      <div class="ac-fe-card-grid">
        ${files
          .map((a) => {
            const isSel = selectedIds.has(a.id);
            const isFlash = flashArtifactId === a.id;
            const isDel = confirmDeleteId === a.id;
            const isRenaming = renamingId === a.id;
            const isImg = isImageArtifact(a);
            const isHtml = isHtmlOrSvgArtifact(a);
            const cMeta = categoryMetaFor(a);
            const roleObj = resolveRoleObj(a);
            const ext = getArtifactExt(a).toUpperCase();
            const displayName = resolveDisplayFilename(a);
            const contentUrl =
              a.previewUrl || `/api/agent-chat/artifacts/${encodeURIComponent(a.id)}/content`;
            const downloadUrl =
              a.downloadUrl || `${contentUrl}${contentUrl.includes('?') ? '&' : '?'}download=1`;
            const canJumpRoom = Boolean(a.roomId && !a.roomDisbanded);
            const expiryHtml = renderExpiryBadge(a);

            return `
              <div
                class="ac-fe-grid-card ${isSel ? 'is-selected' : ''} ${isFlash ? 'is-flash-highlight' : ''}"
                data-fe-row-id="${esc(a.id)}"
              >
                <div class="ac-fe-grid-stage ${isImg ? 'is-img' : `is-${esc(cMeta.tone)}`}">
                  <label class="ac-fe-grid-chk-wrap" title="选中文件">
                    <input type="checkbox" class="ac-fe-chk" data-fe-chk="${esc(a.id)}" ${isSel ? 'checked' : ''} />
                  </label>
                  <div class="ac-fe-grid-top-badges">
                    ${a.pinned ? `<span class="ac-fe-grid-star" title="已收藏">${ART_ICONS.starFilled}</span>` : ''}
                    ${expiryHtml}
                  </div>
                  <button
                    type="button"
                    class="ac-fe-grid-stage-btn"
                    data-fe-open="${esc(a.id)}"
                    title="${isImg ? '点击查看大图' : isHtml ? '新标签打开渲染页面' : '点击直接下载'}"
                  >
                    ${
                      isImg
                        ? `<img class="ac-fe-grid-img" src="${esc(contentUrl)}" alt="${esc(displayName)}" loading="lazy" />`
                        : `
                      <div class="ac-fe-grid-type-badge is-${esc(cMeta.tone)}">
                        ${cMeta.icon}
                        <span class="mono">${esc(ext || cMeta.label)}</span>
                      </div>
                    `
                    }
                  </button>
                </div>

                <div class="ac-fe-grid-body">
                  ${
                    isRenaming
                      ? `
                    <div class="ac-fe-rename-inline">
                      <input type="text" class="ac-input ac-fe-rename-input" id="acArtRenameInput" value="${esc(renamingDraft)}" maxlength="120" />
                      <button type="button" class="ac-btn primary sm ac-fe-icon-btn" id="acBtnArtRenameSave" title="保存">${ART_ICONS.check}</button>
                      <button type="button" class="ac-btn subtle sm ac-fe-icon-btn" id="acBtnArtRenameCancel" title="取消">${ART_ICONS.x}</button>
                    </div>
                  `
                      : `<button type="button" class="ac-fe-grid-title" data-fe-open="${esc(a.id)}" title="${esc(displayName)}">${esc(displayName)}</button>`
                  }
                  <div class="ac-fe-grid-meta">
                    <span class="ac-art-role-pill">${renderRoleAvatar(roleObj, 'xs')}<span>${esc(roleObj.name)}</span></span>
                    <span class="mono">${esc(fmtBytes(a.sizeBytes))}</span>
                    <span class="mono">${esc(fmtTimeShort(a.createdAt))}</span>
                  </div>
                </div>

                <div class="ac-fe-grid-foot">
                  ${
                    isDel
                      ? `
                    <div class="ac-fe-row-actions is-confirming" style="width:100%;justify-content:flex-end;">
                      <button type="button" class="ac-btn danger sm" data-art-del-confirm="${esc(a.id)}" data-keep-file="0">删文件+记录</button>
                      <button type="button" class="ac-btn subtle sm" data-art-del-confirm="${esc(a.id)}" data-keep-file="1">仅索引</button>
                      <button type="button" class="ac-btn subtle sm" data-art-del-cancel="1">取消</button>
                    </div>
                  `
                      : `
                    <a class="ac-btn subtle sm ac-fe-act-btn" href="${esc(downloadUrl)}" download="${esc(a.filename || displayName)}" title="下载">${ART_ICONS.download}<span>下载</span></a>
                    ${
                      canJumpRoom
                        ? `<button type="button" class="ac-btn subtle sm ac-fe-act-btn" data-art-jump-room="${esc(a.roomId)}" data-art-jump-msg="${esc(a.messageId || '')}" title="定位原对话"><span>原对话 ↗</span></button>`
                        : `<button type="button" class="ac-btn subtle sm ac-fe-act-btn is-disabled-muted" disabled title="原对话不可用"><span>原对话 ↗</span></button>`
                    }
                    <div class="ac-fe-grid-foot-right">
                      <button type="button" class="ac-btn ${a.pinned ? 'warn' : 'subtle'} sm ac-fe-icon-btn" data-art-pin="${esc(a.id)}" data-next-pin="${a.pinned ? '0' : '1'}" title="${a.pinned ? '取消收藏' : '收藏'}">${a.pinned ? ART_ICONS.starFilled : ART_ICONS.star}</button>
                      <button type="button" class="ac-btn subtle sm ac-fe-icon-btn" data-art-rename-start="${esc(a.id)}" data-cur-title="${esc(a.title || a.filename || '')}" title="重命名">${ART_ICONS.edit}</button>
                      <button type="button" class="ac-btn subtle sm ac-fe-icon-btn ac-fe-del-ic" data-art-del-ask="${esc(a.id)}" title="删除">${ART_ICONS.trash}</button>
                    </div>
                  `
                  }
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderVaultTab(tree, view) {
    const storageInfo = getStorageDisplayInfo();
    const freeBytes = Number(storageHealth?.freeBytes || 0);
    const retentionChip = rules.retentionEnabled
      ? `超 ${rules.retentionDays} 天清理`
      : '清理已关闭';
    const statusPillText = `📂 ${storageInfo.primary}${freeBytes > 0 ? ` · 可用 ${fmtBytes(freeBytes)}` : ''} · ${retentionChip}`;

    const breadcrumbsHtml = view.breadcrumbs
      .map((seg, idx) => {
        const isLast = idx === view.breadcrumbs.length - 1;
        return `
          ${idx > 0 ? `<span class="ac-fe-bc-sep" aria-hidden="true">›</span>` : ''}
          <button
            type="button"
            class="ac-fe-bc-seg ${isLast ? 'is-current' : ''}"
            data-fe-nav-kind="${esc(seg.targetNav.kind)}"
            data-fe-nav-key="${esc(seg.targetNav.key)}"
            data-fe-nav-date="${esc(seg.targetNav.dateKey)}"
            ${isLast ? 'aria-current="location"' : ''}
          >${esc(seg.label)}</button>
        `;
      })
      .join('');

    let bodyContentHtml = '';
    if (loading && !allArtifacts.length) {
      bodyContentHtml = renderViewLoadingStageHtml({
        title: '正在加载产物文件',
        subtitle: '扫描归档目录与预览元数据…',
        layout: 'cards',
        tone: 'indigo',
        compact: true,
      });
    } else if (!view.files.length && !view.subfolders.length) {
      const hasActiveFilters = Boolean(filterQ.trim() || filterCategory !== 'all' || nav.kind !== 'all');
      bodyContentHtml = `
        <div class="ac-art-empty-state">
          <div class="ac-art-empty-ico">${ART_ICONS.folder}</div>
          <div style="font-weight:600;color:var(--text-primary);">当前目录下暂无符合条件的产物</div>
          <div style="font-size:12px;color:var(--text-muted);">AI 对话生成的文件、HTML 页面、图片和上传附件会自动按角色/频道/日期归档于此</div>
          ${
            hasActiveFilters
              ? `<button type="button" class="ac-btn subtle sm" id="acBtnArtResetFilters">返回全部产物</button>`
              : ''
          }
        </div>
      `;
    } else {
      const foldersHtml = renderSubfoldersStrip(view.subfolders);
      const filesSectionHtml = view.files.length
        ? `
          <div class="ac-fe-files-block">
            ${
              view.subfolders.length
                ? `<div class="ac-fe-section-label"><span>文件列表</span><span class="mono">${view.files.length}</span></div>`
                : ''
            }
            ${viewMode === 'grid' ? renderFileGrid(view.files) : renderFileTable(view.files)}
          </div>
        `
        : `
          <div class="ac-fe-files-empty-hint">
            当前筛选条件下暂无匹配文件${filterCategory !== 'all' ? '，可点击「全部」查看该目录下所有类型' : ''}
          </div>
        `;
      bodyContentHtml = `${foldersHtml}${filesSectionHtml}`;
    }

    return `
      <div class="ac-fe-shell">
        ${renderTreeSidebar(tree)}

        <section class="ac-pane ac-fe-main" aria-label="产物文件管理器">
          <!-- Top Explorer Bar -->
          <div class="ac-fe-topbar">
            <div class="ac-fe-topbar-left">
              <button
                type="button"
                class="ac-btn subtle sm ac-fe-tree-mobile-btn"
                id="acFeToggleTree"
                title="展开/收起目录树"
              >${ART_ICONS.panelLeft}<span>目录</span></button>
              <nav class="ac-fe-breadcrumbs" aria-label="当前路径">
                ${breadcrumbsHtml}
              </nav>
            </div>

            <div class="ac-fe-topbar-right">
              <div class="ac-fe-search-wrap">
                <span class="ac-fe-search-ic">${ART_ICONS.search}</span>
                <input
                  type="text"
                  class="ac-input ac-fe-search"
                  id="acArtSearch"
                  name="homenet_art_search_q"
                  autocomplete="off"
                  value="${esc(filterQ)}"
                  placeholder="搜索文件名 / 对话…"
                />
                ${
                  filterQ
                    ? `<button type="button" class="ac-fe-search-clear" id="acFeSearchClear" title="清除搜索">${ART_ICONS.x}</button>`
                    : ''
                }
              </div>

              <div class="ac-seg ac-fe-view-seg" role="group" aria-label="视图切换">
                <button type="button" class="ac-seg-btn ${viewMode === 'table' ? 'active' : ''}" data-fe-view="table" title="列表视图">${ART_ICONS.list}<span>列表</span></button>
                <button type="button" class="ac-seg-btn ${viewMode === 'grid' ? 'active' : ''}" data-fe-view="grid" title="网格缩略图视图">${ART_ICONS.grid}<span>网格</span></button>
              </div>

              <select class="ac-input ac-compact-select ac-fe-sort-select" id="acArtSortFilter" aria-label="排序方式">
                <option value="newest" ${filterSort === 'newest' ? 'selected' : ''}>最新</option>
                <option value="name" ${filterSort === 'name' ? 'selected' : ''}>文件名</option>
                <option value="largest" ${filterSort === 'largest' ? 'selected' : ''}>大小</option>
              </select>

              <button type="button" class="ac-btn subtle sm" id="acBtnArtRefresh" title="刷新产物列表">${ART_ICONS.refresh}<span>刷新</span></button>
            </div>
          </div>

          <!-- Compact Type Filter Pills + NAS Status Pill Row -->
          <div class="ac-fe-filter-bar">
            <div class="ac-fe-cat-pills" role="group" aria-label="文件类型筛选">
              ${CATEGORY_TABS.map((c) => {
                const cnt = view.categoryCounts[c.id] ?? 0;
                const active = filterCategory === c.id;
                return `
                  <button
                    type="button"
                    class="ac-fe-cat-pill ${active ? 'active' : ''}"
                    data-art-cat="${esc(c.id)}"
                  >
                    <span>${esc(c.label)}</span>
                    ${c.id === 'all' || cnt > 0 ? `<span class="ac-fe-cat-cnt mono">${cnt}</span>` : ''}
                  </button>
                `;
              }).join('')}
            </div>

            <button
              type="button"
              class="ac-fe-status-pill mono"
              id="acBtnStorageStatusPill"
              title="${esc(statusPillText)}${storageInfo.hasDistinctMount ? `（容器挂载：${storageInfo.containerRoot}）` : ''} · 点击前往存储与清理规则"
            >${esc(statusPillText)}</button>
          </div>

          <!-- Batch Action Toolbar (shown smoothly when >= 1 file checked) -->
          ${renderBatchBar(view.files)}

          <!-- Scrollable Explorer Canvas (Subfolders + Files) -->
          <div class="ac-fe-canvas" id="acFeCanvasScroll">
            ${bodyContentHtml}
          </div>
        </section>
      </div>
    `;
  }

  /* ===================== Render: Storage & Cleanup Tab ===================== */

  function renderStorageTab() {
    const storageInfo = getStorageDisplayInfo();
    const activeDefaultTarget =
      targets.find((t) => t.id === rules.defaultTargetId) || targets.find((t) => isProtectedLocalTarget(t)) || null;
    const previewBase =
      !activeDefaultTarget || isProtectedLocalTarget(activeDefaultTarget)
        ? storageInfo.rawPath
        : defaultLocalRoot;
    const previewPath = renderPreviewPathExample(rules.pathTemplate, activeDefaultTarget, previewBase);
    const p = targetDraft.protocol || 'smb';
    const isFileOnlyMode = isFileOnlyDeleteMode(rules.retentionDeleteMode);

    const healthTotal = Number(storageHealth?.totalBytes || 0);
    const healthFree = Number(storageHealth?.freeBytes || 0);
    const healthUsedPct =
      healthTotal > 0 ? Math.min(100, Math.max(0, Math.round(((healthTotal - healthFree) / healthTotal) * 100))) : 0;

    const targetFormHtml = targetFormMode
      ? `
        <div class="ac-tg-form" id="acTgFormBox">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <strong style="font-size:12.5px;">${targetFormMode === 'edit' ? '编辑存储目标' : '新增外置存储目标'}</strong>
            <button type="button" class="ac-btn subtle sm" id="acBtnTgCancel">取消</button>
          </div>
          <div class="ac-re-row-2">
            <div>
              <label class="ac-field-label" for="acTgName">目标名称 *</label>
              <input class="ac-input" id="acTgName" name="homenet_tg_name" autocomplete="off" value="${esc(targetDraft.name)}" placeholder="例如：飞牛 NAS SMB / 群晖 WebDAV / MinIO" />
            </div>
            <div>
              <label class="ac-field-label" for="acTgProto">存储协议</label>
              <select class="ac-input" id="acTgProto" ${targetFormMode === 'edit' && isProtectedLocalTarget({ id: targetFormEditingId }) ? 'disabled' : ''}>
                <option value="local" ${p === 'local' ? 'selected' : ''}>本地磁盘 / 挂载目录 (local)</option>
                <option value="smb" ${p === 'smb' ? 'selected' : ''}>SMB 2/3 共享 (飞牛 / 群晖 / Windows)</option>
                <option value="webdav" ${p === 'webdav' ? 'selected' : ''}>WebDAV (Nextcloud / 飞牛 / 通用 DAV)</option>
                <option value="openlist" ${p === 'openlist' ? 'selected' : ''}>OpenList / AList 聚合网盘</option>
                <option value="s3" ${p === 's3' ? 'selected' : ''}>S3 兼容对象存储 (MinIO / R2 / OSS)</option>
                <option value="http" ${p === 'http' ? 'selected' : ''}>自定义外置 HTTP / Webhook</option>
              </select>
            </div>
          </div>
          ${
            p === 'local'
              ? `
            <div>
              <label class="ac-field-label" for="acTgRootDir">本地 / 挂载落盘目录路径 (rootDir)</label>
              <input class="ac-input mono" id="acTgRootDir" name="homenet_tg_rootdir" autocomplete="off" spellcheck="false" value="${esc(targetDraft.rootDir)}" placeholder="${esc(defaultLocalRoot)}（留空使用默认目录）" />
            </div>
          `
              : p === 'smb'
                ? `
            <div class="ac-re-row-2">
              <div>
                <label class="ac-field-label" for="acTgSmbHost">SMB 主机 IP / 域名 *</label>
                <input class="ac-input mono" id="acTgSmbHost" autocomplete="off" spellcheck="false" value="${esc(targetDraft.host)}" placeholder="192.168.31.10" />
              </div>
              <div>
                <label class="ac-field-label" for="acTgSmbShare">共享名称 (share) *</label>
                <input class="ac-input mono" id="acTgSmbShare" autocomplete="off" spellcheck="false" value="${esc(targetDraft.share)}" placeholder="kuro-cache" />
              </div>
            </div>
            <div class="ac-re-row-2">
              <div>
                <label class="ac-field-label" for="acTgRootPath">子目录前缀 (rootPath)</label>
                <input class="ac-input mono" id="acTgRootPath" autocomplete="off" spellcheck="false" value="${esc(targetDraft.rootPath)}" placeholder="artifacts" />
              </div>
              <div>
                <label class="ac-field-label" for="acTgSmbPort">端口 / 域 (默认 445)</label>
                <div style="display:flex;gap:6px;">
                  <input class="ac-input mono" id="acTgSmbPort" style="width:88px;" value="${esc(targetDraft.port || '445')}" placeholder="445" />
                  <input class="ac-input mono" id="acTgSmbDomain" value="${esc(targetDraft.domain)}" placeholder="WORKGROUP（可选）" />
                </div>
              </div>
            </div>
            <div class="ac-re-row-2">
              <div>
                <label class="ac-field-label" for="acTgUser">用户名 (username)</label>
                <input class="ac-input mono" id="acTgUser" autocomplete="off" data-lpignore="true" data-1p-ignore="true" value="${esc(targetDraft.username)}" placeholder="smb-user" />
              </div>
              <div>
                <label class="ac-field-label" for="acTgPassword">密码 (password)</label>
                ${renderSecretInput({ id: 'acTgPassword', name: 'homenet_tg_smb_pass', value: targetDraft.password, placeholder: targetFormMode === 'edit' ? '留空保持原密码不变' : '输入 SMB 密码' })}
              </div>
            </div>
          `
                : p === 'openlist'
                  ? `
            <div class="ac-re-row-2">
              <div>
                <label class="ac-field-label" for="acTgBaseUrl">OpenList / AList 地址 *</label>
                <input class="ac-input mono" id="acTgBaseUrl" autocomplete="off" spellcheck="false" value="${esc(targetDraft.baseUrl)}" placeholder="http://192.168.31.10:5244" />
              </div>
              <div>
                <label class="ac-field-label" for="acTgRootPath">远端目录路径 (rootPath)</label>
                <input class="ac-input mono" id="acTgRootPath" autocomplete="off" spellcheck="false" value="${esc(targetDraft.rootPath)}" placeholder="/kuro-artifacts" />
              </div>
            </div>
            <div class="ac-re-row-2">
              <div>
                <label class="ac-field-label" for="acTgOpenlistAuthMode">认证方式</label>
                <select class="ac-input" id="acTgOpenlistAuthMode">
                  <option value="token" ${targetDraft.authMode !== 'password' ? 'selected' : ''}>访问令牌 (Token)</option>
                  <option value="password" ${targetDraft.authMode === 'password' ? 'selected' : ''}>账号 + 密码</option>
                </select>
              </div>
              <div>
                ${
                  targetDraft.authMode === 'password'
                    ? `
                  <label class="ac-field-label" for="acTgUser">用户名 *</label>
                  <input class="ac-input mono" id="acTgUser" autocomplete="off" value="${esc(targetDraft.username)}" placeholder="admin" />
                `
                    : `
                  <label class="ac-field-label" for="acTgBearerToken">访问令牌 (Token) *</label>
                  ${renderSecretInput({ id: 'acTgBearerToken', name: 'homenet_tg_ol_token', value: targetDraft.bearerToken, placeholder: targetFormMode === 'edit' ? '留空保持原 Token 不变' : '粘贴 OpenList Token' })}
                `
                }
              </div>
            </div>
            ${
              targetDraft.authMode === 'password'
                ? `
              <div>
                <label class="ac-field-label" for="acTgPassword">密码</label>
                ${renderSecretInput({ id: 'acTgPassword', name: 'homenet_tg_ol_pass', value: targetDraft.password, placeholder: targetFormMode === 'edit' ? '留空保持原密码不变' : '输入 OpenList 密码' })}
              </div>
            `
                : ''
            }
          `
                  : p === 'webdav'
                    ? `
            <div class="ac-re-row-2">
              <div>
                <label class="ac-field-label" for="acTgBaseUrl">WebDAV 服务地址 (baseUrl) *</label>
                <input class="ac-input mono" id="acTgBaseUrl" name="homenet_tg_dav_baseurl" autocomplete="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" value="${esc(targetDraft.baseUrl)}" placeholder="https://192.168.31.10:5006/dav" />
              </div>
              <div>
                <label class="ac-field-label" for="acTgRootPrefix">远端根目录前缀 (rootPrefix)</label>
                <input class="ac-input mono" id="acTgRootPrefix" name="homenet_tg_dav_prefix" autocomplete="off" spellcheck="false" value="${esc(targetDraft.rootPrefix)}" placeholder="kuro-artifacts" />
              </div>
            </div>
            <div class="ac-re-row-2">
              <div>
                <label class="ac-field-label" for="acTgUser">用户名 (username)</label>
                <input class="ac-input mono" id="acTgUser" name="homenet_tg_dav_user" autocomplete="off" data-lpignore="true" data-1p-ignore="true" value="${esc(targetDraft.username)}" placeholder="dav-user" />
              </div>
              <div>
                <label class="ac-field-label" for="acTgPassword">密码 (password)</label>
                ${renderSecretInput({ id: 'acTgPassword', name: 'homenet_tg_dav_pass', value: targetDraft.password, placeholder: targetFormMode === 'edit' ? '留空保持原密码不变' : '输入 WebDAV 密码' })}
              </div>
            </div>
            <div>
              <label class="ac-field-label" for="acTgBearerToken">Bearer Token（可选，优先于账号密码）</label>
              ${renderSecretInput({ id: 'acTgBearerToken', name: 'homenet_tg_dav_token', value: targetDraft.bearerToken, placeholder: targetFormMode === 'edit' ? '留空保持原 Token 不变' : '可选 Bearer 令牌' })}
            </div>
          `
                    : p === 's3'
                      ? `
            <div class="ac-re-row-2">
              <div>
                <label class="ac-field-label" for="acTgEndpoint">S3 Endpoint *</label>
                <input class="ac-input mono" id="acTgEndpoint" name="homenet_tg_s3_endpoint" autocomplete="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" value="${esc(targetDraft.endpoint)}" placeholder="https://s3.home.lan:9000" />
              </div>
              <div>
                <label class="ac-field-label" for="acTgBucket">Bucket 名称 *</label>
                <input class="ac-input mono" id="acTgBucket" name="homenet_tg_s3_bucket" autocomplete="off" value="${esc(targetDraft.bucket)}" placeholder="kuro-artifacts" />
              </div>
            </div>
            <div class="ac-re-row-2">
              <div>
                <label class="ac-field-label" for="acTgAccessKeyId">Access Key ID *</label>
                <input class="ac-input mono" id="acTgAccessKeyId" name="homenet_tg_s3_ak" autocomplete="off" data-lpignore="true" data-1p-ignore="true" value="${esc(targetDraft.accessKeyId)}" placeholder="AKIA..." />
              </div>
              <div>
                <label class="ac-field-label" for="acTgSecretAccessKey">Secret Access Key *</label>
                ${renderSecretInput({ id: 'acTgSecretAccessKey', name: 'homenet_tg_s3_sk', value: targetDraft.secretAccessKey, placeholder: targetFormMode === 'edit' ? '留空保持原密钥不变' : '输入 S3 Secret Key' })}
              </div>
            </div>
            <div class="ac-re-row-2">
              <div>
                <label class="ac-field-label" for="acTgRegion">Region</label>
                <input class="ac-input mono" id="acTgRegion" autocomplete="off" value="${esc(targetDraft.region || 'us-east-1')}" placeholder="us-east-1" />
              </div>
              <div>
                <label class="ac-field-label" for="acTgKeyPrefix">对象前缀 (keyPrefix)</label>
                <input class="ac-input mono" id="acTgKeyPrefix" autocomplete="off" value="${esc(targetDraft.keyPrefix)}" placeholder="kuro-artifacts" />
              </div>
            </div>
          `
                      : `
            <div class="ac-re-row-2">
              <div>
                <label class="ac-field-label" for="acTgUploadUrl">HTTP 上传地址 (uploadUrl) *</label>
                <input class="ac-input mono" id="acTgUploadUrl" name="homenet_tg_http_upload" autocomplete="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" value="${esc(targetDraft.uploadUrl)}" placeholder="https://192.168.31.12:8090/upload/{path}" />
              </div>
              <div>
                <label class="ac-field-label" for="acTgUploadMethod">请求方式 (uploadMethod)</label>
                <select class="ac-input" id="acTgUploadMethod">
                  <option value="PUT" ${targetDraft.uploadMethod !== 'POST' ? 'selected' : ''}>PUT</option>
                  <option value="POST" ${targetDraft.uploadMethod === 'POST' ? 'selected' : ''}>POST</option>
                </select>
              </div>
            </div>
            <div class="ac-re-row-2">
              <div>
                <label class="ac-field-label" for="acTgPublicBaseUrl">外链 / 下载基址 (publicBaseUrl)</label>
                <input class="ac-input mono" id="acTgPublicBaseUrl" autocomplete="off" spellcheck="false" value="${esc(targetDraft.publicBaseUrl)}" placeholder="https://files.home.lan/{path}" />
              </div>
              <div>
                <label class="ac-field-label" for="acTgAuthHeader">鉴权头 (authHeader)</label>
                ${renderSecretInput({ id: 'acTgAuthHeader', name: 'homenet_tg_http_auth', value: targetDraft.authHeader, placeholder: targetFormMode === 'edit' ? '留空保持原鉴权头不变' : 'Bearer xxx 或 X-API-Key: xxx' })}
              </div>
            </div>
          `
          }
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:4px;">
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
              <label class="ac-inline-chk"><input type="checkbox" id="acTgEnabled" ${targetDraft.enabled ? 'checked' : ''} /><span>启用</span></label>
              <label class="ac-inline-chk"><input type="checkbox" id="acTgIsDefault" ${targetDraft.isDefault ? 'checked' : ''} /><span>设为默认目标</span></label>
              ${p === 's3' ? `<label class="ac-inline-chk"><input type="checkbox" id="acTgPathStyle" ${targetDraft.forcePathStyle !== false ? 'checked' : ''} /><span>Path-Style (MinIO 推荐)</span></label>` : ''}
            </div>
            <button type="button" class="ac-btn primary sm" id="acBtnTgSave" ${targetFormBusy ? 'disabled' : ''}>${targetFormBusy ? '保存中…' : '保存目标'}</button>
          </div>
        </div>
      `
      : '';

    const cleanupPreviewHtml = cleanupPreview
      ? `
        <div class="ac-cleanup-preview-box">
          <div class="ac-cleanup-preview-head">
            <span>待清理预演：<strong>${cleanupPreview.count}</strong> 件产物，预计释放 <strong class="mono">${esc(fmtBytes(cleanupPreview.totalBytes))}</strong></span>
            <button type="button" class="ac-btn subtle sm" id="acBtnCloseCleanupPreview">收起</button>
          </div>
          ${
            cleanupPreview.items.length
              ? `
            <div class="ac-cleanup-preview-list">
              ${cleanupPreview.items
                .slice(0, 30)
                .map(
                  (it) => `
                <div class="ac-cleanup-preview-row">
                  <div class="ac-cleanup-preview-main">
                    <span class="ac-cleanup-preview-title" title="${esc(it.title || it.id)}">${esc(it.title || it.id)}</span>
                    <span class="ac-cleanup-preview-sub">
                      ${it.roleName ? `<span>${esc(it.roleName)}</span> · ` : ''}
                      ${it.roomTitle ? `<span>${esc(it.roomTitle)}</span> · ` : ''}
                      <span class="mono">${esc(it.storagePath || '')}</span>
                    </span>
                  </div>
                  <div class="ac-cleanup-preview-right mono">
                    <span>${esc(fmtBytes(it.sizeBytes))}</span>
                    <span class="ac-pill warn">${Math.max(0, Math.round(Number(it.ageDays || 0)))} 天前</span>
                  </div>
                </div>
              `
                )
                .join('')}
              ${
                cleanupPreview.items.length > 30
                  ? `<div class="ac-cleanup-preview-more mono">其余 ${cleanupPreview.items.length - 30} 项已省略显示</div>`
                  : ''
              }
            </div>
          `
              : `<div class="ac-cleanup-preview-empty">🎉 当前没有任何超过 ${rules.retentionDays} 天的待清理产物</div>`
          }
        </div>
      `
      : '';

    return `
      <div class="ac-storage-grid">
        <!-- Left Column: Subdirectory Template + Auto-Cleanup Policy -->
        <div class="ac-storage-col">
          <section class="ac-pane ac-storage-card">
            <div class="ac-engine-card-head">
              <div class="ac-engine-card-title ac-title-with-ico">${ART_ICONS.sliders}<span>归档路径与子目录模板</span></div>
              <button type="button" class="ac-btn primary sm" id="acBtnSaveArtRules" ${rulesSaving ? 'disabled' : ''}>${rulesSaving ? '保存中…' : '保存规则'}</button>
            </div>

            <div class="ac-storage-health-strip">
              <div class="ac-storage-health-top">
                <div class="ac-storage-path-stack">
                  <span class="ac-title-with-ico ac-storage-primary-path mono" title="${esc(storageInfo.primary)}">
                    <span>📂 ${esc(storageInfo.primary)}</span>
                  </span>
                  ${
                    storageInfo.hasDistinctMount
                      ? `<span class="ac-storage-mount-sub mono" title="容器内实际挂载路径">容器挂载：${esc(storageInfo.containerRoot)}</span>`
                      : ''
                  }
                </div>
                <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                  ${
                    storageHealth
                      ? `<span class="ac-pill ${storageHealth.writable !== false ? 'ok' : 'warn'}">${storageHealth.writable !== false ? '可读写' : '只读/不可写'}</span>`
                      : ''
                  }
                  ${
                    healthFree > 0
                      ? `<span class="mono" style="font-size:11px;color:var(--text-muted);">可用 ${esc(fmtBytes(healthFree))}${healthTotal > 0 ? ` / ${esc(fmtBytes(healthTotal))}` : ''}</span>`
                      : ''
                  }
                </div>
              </div>
              ${
                healthTotal > 0
                  ? `<div class="ac-storage-bar"><span style="width:${healthUsedPct}%;"></span></div>`
                  : ''
              }
            </div>

            <div class="ac-engine-fields">
              <div>
                <label class="ac-field-label" for="acRuleDefaultTarget">默认落盘存储目标</label>
                <select class="ac-input" id="acRuleDefaultTarget">
                  ${
                    targets.length
                      ? targets
                          .map(
                            (t) =>
                              `<option value="${esc(t.id)}" ${rules.defaultTargetId === t.id ? 'selected' : ''}>${esc(t.name)} (${esc(t.protocol)})</option>`
                          )
                          .join('')
                      : `<option value="target-local-default">默认本机/挂载目录 (local)</option>`
                  }
                </select>
              </div>

              <div>
                <label class="ac-field-label" for="acRulePathTpl">子目录落盘模板</label>
                <div class="ac-gw-tpl-row" style="margin-bottom:6px;">
                  ${ARCHIVE_PRESETS.map(
                    (pr) =>
                      `<button type="button" class="ac-gw-tpl-btn ${rules.pathTemplate === pr.tpl ? 'active' : ''}" data-art-path-preset="${esc(pr.tpl)}" title="${esc(pr.desc)}">${esc(pr.label)}</button>`
                  ).join('')}
                </div>
                <input
                  type="text"
                  class="ac-input mono"
                  id="acRulePathTpl"
                  name="homenet_rule_path_tpl"
                  autocomplete="off"
                  spellcheck="false"
                  value="${esc(rules.pathTemplate)}"
                />
                <div class="ac-var-chips-row" aria-label="插入路径变量">
                  <span class="ac-var-chips-lbl">点击插入变量：</span>
                  ${PATH_VAR_CHIPS.map(
                    (v) =>
                      `<button type="button" class="ac-var-chip mono" data-art-insert-var="${esc(v.token)}" title="插入 ${esc(v.hint)}">${esc(v.token)}</button>`
                  ).join('')}
                </div>
                <div class="ac-rule-preview mono" id="acRulePathPreview" title="${esc(previewPath)}">
                  实时示例：${esc(previewPath)}
                </div>
              </div>

              <div class="ac-rule-toggles">
                <label class="ac-rd-switch-row is-compact">
                  <input type="checkbox" id="acRuleAutoGen" ${rules.autoArchiveGenerated ? 'checked' : ''} />
                  <span>自动归档 AI 生成的 HTML / 报告 / 代码 / 配置产物</span>
                </label>
                <label class="ac-rd-switch-row is-compact">
                  <input type="checkbox" id="acRuleAutoUp" ${rules.autoArchiveUploads ? 'checked' : ''} />
                  <span>自动归档对话与小黑抽屉上传的图片与文件</span>
                </label>
                <label class="ac-rd-switch-row is-compact">
                  <input type="checkbox" id="acRuleKeepMirror" ${rules.keepLocalMirror ? 'checked' : ''} />
                  <span>写入外置存储时保留本地磁盘镜像（离线秒开访问）</span>
                </label>
              </div>
            </div>
          </section>

          <!-- Card 2: Auto-Cleanup Policy Card -->
          <section class="ac-pane ac-storage-card ac-cleanup-card" id="acArtCleanupCard">
            <div class="ac-engine-card-head">
              <div class="ac-engine-card-title ac-title-with-ico">${ART_ICONS.clock}<span>定时清理规则（自动保留策略）</span></div>
              <button type="button" class="ac-btn primary sm" id="acBtnSaveCleanupRules" ${rulesSaving ? 'disabled' : ''}>${rulesSaving ? '保存中…' : '保存清理策略'}</button>
            </div>

            <div class="ac-engine-fields">
              <label class="ac-rd-switch-row is-compact">
                <input type="checkbox" id="acRuleRetEnabled" ${rules.retentionEnabled ? 'checked' : ''} />
                <span><strong>启用自动清理</strong>（定时回收超期未收藏产物，防止磁盘占满）</span>
              </label>

              <div class="ac-cleanup-days-row">
                <div style="width:124px;flex-shrink:0;">
                  <label class="ac-field-label" for="acRuleRetDays">保留天数</label>
                  <input
                    type="number"
                    class="ac-input mono"
                    id="acRuleRetDays"
                    min="1"
                    max="3650"
                    value="${esc(String(rules.retentionDays || 30))}"
                  />
                </div>
                <div class="ac-cleanup-preset-chips">
                  <span class="ac-field-label">快捷天数</span>
                  <div class="ac-gw-tpl-row">
                    ${RETENTION_PRESETS.map(
                      (pr) =>
                        `<button type="button" class="ac-gw-tpl-btn ${Number(rules.retentionDays) === pr.days ? 'active' : ''}" data-art-ret-days="${pr.days}">${esc(pr.label)}</button>`
                    ).join('')}
                  </div>
                </div>
              </div>

              <label class="ac-rd-switch-row is-compact">
                <input type="checkbox" id="acRuleRetProtectPinned" ${rules.retentionProtectPinned ? 'checked' : ''} />
                <span><strong>收藏产物永久保留</strong>（不受超期自动清理影响）</span>
              </label>

              <div>
                <label class="ac-field-label" for="acRuleRetDeleteMode">超期清理模式</label>
                <select class="ac-input" id="acRuleRetDeleteMode">
                  <option value="${esc(deleteModeAllToken)}" ${!isFileOnlyMode ? 'selected' : ''}>同时删除磁盘文件与记录（彻底释放空间）</option>
                  <option value="${esc(deleteModeFileOnlyToken)}" ${isFileOnlyMode ? 'selected' : ''}>仅清理磁盘文件、保留记录索引</option>
                </select>
              </div>

              <div class="ac-cleanup-actions">
                <button type="button" class="ac-btn subtle sm" id="acBtnCleanupPreview" ${cleanupPreviewLoading ? 'disabled' : ''}>
                  ${ART_ICONS.eye}<span>${cleanupPreviewLoading ? '扫描中…' : '预览待清理清单'}</span>
                </button>
                ${
                  cleanupConfirmOpen
                    ? `
                  <span class="ac-gw-del-confirm">
                    <button type="button" class="ac-btn danger sm" id="acBtnCleanupRunConfirm" ${cleanupRunning ? 'disabled' : ''}>${cleanupRunning ? '清理中…' : '确认立即清理'}</button>
                    <button type="button" class="ac-btn subtle sm" id="acBtnCleanupRunCancel">取消</button>
                  </span>
                `
                    : `<button type="button" class="ac-btn danger sm" id="acBtnCleanupRunAsk" ${cleanupRunning ? 'disabled' : ''}>${ART_ICONS.trash}<span>${cleanupRunning ? '清理中…' : '立即执行清理'}</span></button>`
                }
              </div>

              ${cleanupPreviewHtml}

              <div class="ac-cleanup-lastrun mono">
                上次自动清理：${rules.retentionLastRunAt ? `${esc(fmtTimeShort(rules.retentionLastRunAt))}${rules.retentionLastSummary ? ` · ${esc(rules.retentionLastSummary)}` : ''}` : '尚未运行过自动清理'}
              </div>
            </div>
          </section>
        </div>

        <!-- Right Column: Storage Protocol Targets -->
        <section class="ac-pane ac-storage-pane">
          <div class="ac-engine-card-head">
            <div class="ac-engine-card-title ac-title-with-ico">${ART_ICONS.hardDrive}<span>存储目标与外置协议 (${targets.length})</span></div>
            <button type="button" class="ac-btn primary sm" id="acBtnAddTarget">${targetFormMode === 'add' ? '收起表单' : `${ART_ICONS.plus}<span>新增目标</span>`}</button>
          </div>

          ${targetFormHtml}

          <div class="ac-tg-list">
            ${
              targets.length
                ? targets
                    .map((t) => {
                      const pMeta = PROTOCOL_META[t.protocol] || PROTOCOL_META.local;
                      const isDef = rules.defaultTargetId === t.id || Boolean(t.isDefault);
                      const isMirror = !isDef && rules.mirrorTargetIds.includes(t.id);
                      const isProtected = isProtectedLocalTarget(t);
                      const isDel = confirmDeleteTargetId === t.id;
                      const isTesting = testingTargetId === t.id;
                      const summaryLoc = isProtected
                        ? storageInfo.primary
                        : formatTargetLocation(t, defaultLocalRoot);

                      return `
                        <div class="ac-tg-card ${isDef ? 'is-default' : ''}">
                          <div class="ac-tg-top">
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">
                              <strong class="ac-title-with-ico" style="font-size:12.5px;">${pMeta.icon}<span>${esc(t.name)}</span></strong>
                              <span class="ac-pill ${pMeta.tone}">${esc(pMeta.label)}</span>
                              ${isProtected ? '<span class="ac-pill blue">默认挂载卷</span>' : ''}
                              ${isDef ? '<span class="ac-pill ok">当前默认</span>' : ''}
                              ${isMirror ? '<span class="ac-pill indigo">异步镜像</span>' : ''}
                              ${t.enabled === false ? '<span class="ac-pill">已停用</span>' : ''}
                              ${t.hasSecret ? '<span class="ac-pill indigo">已配密钥</span>' : ''}
                            </div>
                          </div>
                          <div class="ac-tg-loc mono" title="${esc(summaryLoc)}">${esc(summaryLoc)}</div>
                          ${
                            isProtected && storageInfo.hasDistinctMount
                              ? `<div class="ac-tg-loc mono" style="opacity:0.78;">容器挂载：${esc(storageInfo.containerRoot)}</div>`
                              : ''
                          }
                          ${
                            isProtected && healthFree > 0
                              ? `<div class="ac-tg-health mono">📂 挂载目录可用空间：${esc(fmtBytes(healthFree))}${healthTotal > 0 ? ` / ${esc(fmtBytes(healthTotal))}` : ''}</div>`
                              : ''
                          }
                          ${
                            t.lastTestMessage
                              ? `<div class="ac-tg-loc mono" style="color:${t.lastTestStatus === 'ok' ? 'var(--ok-text, #059669)' : 'var(--warn-text, #b45309)'};">最近测试：${esc(t.lastTestMessage)}</div>`
                              : ''
                          }
                          <div class="ac-tg-actions">
                            <button type="button" class="ac-btn subtle sm" data-tg-test="${esc(t.id)}" ${isTesting ? 'disabled' : ''}>${isTesting ? '测试中…' : `${ART_ICONS.zap}<span>测试连接</span>`}</button>
                            ${!isDef ? `<button type="button" class="ac-btn subtle sm" data-tg-default="${esc(t.id)}">设为默认</button>` : ''}
                            ${
                              !isDef && t.enabled !== false
                                ? `<button type="button" class="ac-btn ${isMirror ? 'primary' : 'subtle'} sm" data-tg-mirror="${esc(t.id)}" ${mirrorTogglingId === t.id ? 'disabled' : ''}>${ART_ICONS.repeat}<span>${isMirror ? '取消镜像' : '异步镜像'}</span></button>`
                                : ''
                            }
                            <button type="button" class="ac-btn subtle sm" data-tg-edit="${esc(t.id)}">编辑</button>
                            ${
                              !isProtected
                                ? isDel
                                  ? `
                                <span class="ac-gw-del-confirm">
                                  <button type="button" class="ac-btn danger sm" data-tg-del-confirm="${esc(t.id)}">确认删除</button>
                                  <button type="button" class="ac-btn subtle sm" data-tg-del-cancel="1">取消</button>
                                </span>
                              `
                                  : `<button type="button" class="ac-btn danger sm" data-tg-del-ask="${esc(t.id)}">删除</button>`
                                : ''
                            }
                          </div>
                        </div>
                      `;
                    })
                    .join('')
                : `<div class="ac-roles-list-empty">暂无存储目标配置</div>`
            }
          </div>
        </section>
      </div>
    `;
  }

  /* ===================== Event Binding ===================== */

  function bindEvents(view) {
    // Main top tabs
    hostEl.querySelectorAll('[data-art-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-art-tab') || 'vault';
        activeTab = next === 'storage' ? 'storage' : 'vault';
        if (activeTab === 'storage') {
          fetchStorageAndRules();
        }
        render({ preserveFocus: false });
      });
    });

    const jumpToStorage = (scrollCleanup = false) => {
      activeTab = 'storage';
      pendingScrollToCleanup = scrollCleanup;
      fetchStorageAndRules();
      render({ preserveFocus: false });
    };

    hostEl.querySelector('#acBtnJumpCleanup')?.addEventListener('click', () => jumpToStorage(true));
    hostEl.querySelector('#acBtnStorageStatusPill')?.addEventListener('click', () => jumpToStorage(false));

    // Mobile tree toggle
    hostEl.querySelector('#acFeToggleTree')?.addEventListener('click', () => {
      mobileTreeOpen = !mobileTreeOpen;
      render({ preserveFocus: false });
    });

    // Tree expand/collapse chevrons
    hostEl.querySelectorAll('[data-fe-tree-toggle]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nodeId = btn.getAttribute('data-fe-tree-toggle') || '';
        if (!nodeId) return;
        if (expandedTreeNodes.has(nodeId)) expandedTreeNodes.delete(nodeId);
        else expandedTreeNodes.add(nodeId);
        render({ preserveFocus: true });
      });
    });

    // Directory navigation (sidebar tree, breadcrumbs, subfolder cards)
    hostEl.querySelectorAll('[data-fe-nav-kind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.getAttribute('data-fe-nav-kind') || 'all';
        const key = btn.getAttribute('data-fe-nav-key') || '';
        const dateKey = btn.getAttribute('data-fe-nav-date') || '';
        setNav({ kind, key, dateKey });
      });
    });

    // Subfolder direct ZIP download
    const folderMap = new Map((view?.subfolders || []).map((f) => [f.id, f]));
    hostEl.querySelectorAll('[data-fe-folder-zip]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const fid = btn.getAttribute('data-fe-folder-zip') || '';
        const f = folderMap.get(fid);
        if (!f || !f.itemIds?.length) return;
        downloadZipBatch(f.itemIds, f.archiveName || f.label, f.id);
      });
    });

    // Search (debounced 200ms)
    hostEl.querySelector('#acArtSearch')?.addEventListener('input', (e) => {
      filterQ = e.target.value;
      if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        searchDebounceTimer = null;
        runServerSearchIfNeeded();
      }, 200);
    });

    hostEl.querySelector('#acFeSearchClear')?.addEventListener('click', () => {
      filterQ = '';
      serverSearchItems = null;
      render({ preserveFocus: false });
    });

    // View toggle (table / grid)
    hostEl.querySelectorAll('[data-fe-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-fe-view') === 'grid' ? 'grid' : 'table';
        if (next === viewMode) return;
        viewMode = next;
        render({ preserveFocus: false });
      });
    });

    // Sort
    hostEl.querySelector('#acArtSortFilter')?.addEventListener('change', (e) => {
      filterSort = e.target.value || 'newest';
      render({ preserveFocus: false });
    });

    // Type filter pills
    hostEl.querySelectorAll('[data-art-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        filterCategory = btn.getAttribute('data-art-cat') || 'all';
        render({ preserveFocus: false });
      });
    });

    // Refresh
    hostEl.querySelector('#acBtnArtRefresh')?.addEventListener('click', () => {
      serverSearchItems = null;
      fetchVault({ silent: false });
      fetchStorageAndRules();
    });

    // Reset filters
    hostEl.querySelector('#acBtnArtResetFilters')?.addEventListener('click', () => {
      filterQ = '';
      serverSearchItems = null;
      filterCategory = 'all';
      setNav({ kind: 'all', key: '', dateKey: '' });
    });

    // Selection checkboxes (master + individual)
    const masterChk = hostEl.querySelector('#acFeSelectAll');
    if (masterChk) {
      masterChk.indeterminate = masterChk.getAttribute('data-indeterminate') === '1';
      masterChk.addEventListener('change', () => {
        const visibleFiles = view?.files || [];
        if (masterChk.checked) {
          for (const a of visibleFiles) selectedIds.add(a.id);
        } else {
          for (const a of visibleFiles) selectedIds.delete(a.id);
        }
        batchDeleteConfirmOpen = false;
        render({ preserveFocus: true });
      });
    }

    hostEl.querySelectorAll('[data-fe-chk]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const id = chk.getAttribute('data-fe-chk') || '';
        if (!id) return;
        if (chk.checked) selectedIds.add(id);
        else selectedIds.delete(id);
        if (selectedIds.size === 0) batchDeleteConfirmOpen = false;
        render({ preserveFocus: true });
      });
    });

    // Batch actions
    hostEl.querySelector('#acFeBatchZip')?.addEventListener('click', () => {
      const lastCrumb = view?.breadcrumbs?.[view.breadcrumbs.length - 1]?.label || 'kuro-artifacts';
      downloadZipBatch(Array.from(selectedIds), `${lastCrumb}-已选${selectedIds.size}项`, 'batch');
    });
    hostEl.querySelector('#acFeBatchPin')?.addEventListener('click', () => handleBatchPin(true));
    hostEl.querySelector('#acFeBatchUnpin')?.addEventListener('click', () => handleBatchPin(false));
    hostEl.querySelector('#acFeBatchDelAsk')?.addEventListener('click', () => {
      batchDeleteConfirmOpen = true;
      render({ preserveFocus: true });
    });
    hostEl.querySelector('#acFeBatchDelCancel')?.addEventListener('click', () => {
      batchDeleteConfirmOpen = false;
      render({ preserveFocus: true });
    });
    hostEl.querySelectorAll('[data-fe-batch-del-confirm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const keepFile = btn.getAttribute('data-fe-batch-del-confirm') === '1';
        handleBatchDelete(keepFile);
      });
    });
    hostEl.querySelector('#acFeBatchClear')?.addEventListener('click', () => {
      selectedIds.clear();
      batchDeleteConfirmOpen = false;
      render({ preserveFocus: true });
    });

    // Primary file click (Image -> Lightbox, HTML -> new tab, others -> download)
    const visibleById = new Map((view?.files || []).map((a) => [a.id, a]));
    hostEl.querySelectorAll('[data-fe-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-fe-open') || '';
        const art = visibleById.get(id) || allArtifacts.find((a) => a.id === id);
        if (art) handlePrimaryFileAction(art);
      });
    });

    // Jump to source conversation
    hostEl.querySelectorAll('[data-art-jump-room]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const roomId = btn.getAttribute('data-art-jump-room') || '';
        const jumpMsgId = btn.getAttribute('data-art-jump-msg') || '';
        if (!roomId) return;
        ctx?.navigate?.('agent-chat', { roomId, jumpMsgId });
      });
    });

    // Single-file pin toggle
    hostEl.querySelectorAll('[data-art-pin]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-art-pin') || '';
        const nextPin = btn.getAttribute('data-next-pin') === '1';
        try {
          const res = await apiPatch(`/api/agent-chat/artifacts/${encodeURIComponent(id)}`, { pinned: nextPin });
          if (destroyed) return;
          const updated = res?.artifact || null;
          allArtifacts = allArtifacts.map((a) =>
            a.id === id ? { ...a, ...(updated || {}), pinned: nextPin } : a
          );
          if (Array.isArray(serverSearchItems)) {
            serverSearchItems = serverSearchItems.map((a) =>
              a.id === id ? { ...a, ...(updated || {}), pinned: nextPin } : a
            );
          }
          if (stats) {
            stats.pinnedCount = Math.max(0, Number(stats.pinnedCount || 0) + (nextPin ? 1 : -1));
          }
          toast(nextPin ? '已收藏产物（自动清理时免删）' : '已取消收藏', 'ok');
          render({ preserveFocus: true });
        } catch (err) {
          toast(err?.message || '更新收藏状态失败', 'danger');
        }
      });
    });

    // Inline rename
    hostEl.querySelectorAll('[data-art-rename-start]').forEach((btn) => {
      btn.addEventListener('click', () => {
        renamingId = btn.getAttribute('data-art-rename-start') || '';
        renamingDraft = btn.getAttribute('data-cur-title') || '';
        confirmDeleteId = '';
        render({ preserveFocus: false });
        const inp = hostEl.querySelector('#acArtRenameInput');
        inp?.focus();
        inp?.select();
      });
    });

    hostEl.querySelector('#acBtnArtRenameCancel')?.addEventListener('click', () => {
      renamingId = '';
      render({ preserveFocus: false });
    });

    const saveRename = async () => {
      const id = renamingId;
      const nextTitle = hostEl.querySelector('#acArtRenameInput')?.value.trim() || '';
      if (!id || !nextTitle) return;
      try {
        const res = await apiPatch(`/api/agent-chat/artifacts/${encodeURIComponent(id)}`, { title: nextTitle });
        if (destroyed) return;
        const updated = res?.artifact || { title: nextTitle };
        allArtifacts = allArtifacts.map((a) => (a.id === id ? { ...a, ...updated, title: nextTitle } : a));
        if (Array.isArray(serverSearchItems)) {
          serverSearchItems = serverSearchItems.map((a) =>
            a.id === id ? { ...a, ...updated, title: nextTitle } : a
          );
        }
        renamingId = '';
        toast('文件名已更新', 'ok');
        render({ preserveFocus: false });
      } catch (err) {
        toast(err?.message || '重命名失败', 'danger');
      }
    };

    hostEl.querySelector('#acBtnArtRenameSave')?.addEventListener('click', saveRename);
    hostEl.querySelector('#acArtRenameInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveRename();
      } else if (e.key === 'Escape') {
        renamingId = '';
        render({ preserveFocus: false });
      }
    });

    // Single-file delete (inline 2-step)
    hostEl.querySelectorAll('[data-art-del-ask]').forEach((btn) => {
      btn.addEventListener('click', () => {
        confirmDeleteId = btn.getAttribute('data-art-del-ask') || '';
        renamingId = '';
        render({ preserveFocus: true });
      });
    });

    hostEl.querySelectorAll('[data-art-del-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        confirmDeleteId = '';
        render({ preserveFocus: true });
      });
    });

    hostEl.querySelectorAll('[data-art-del-confirm]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-art-del-confirm') || '';
        const keepFile = btn.getAttribute('data-keep-file') === '1';
        try {
          await apiDelete(`/api/agent-chat/artifacts/${encodeURIComponent(id)}${keepFile ? '?keepFile=1' : ''}`);
          if (destroyed) return;
          confirmDeleteId = '';
          selectedIds.delete(id);
          allArtifacts = allArtifacts.filter((a) => a.id !== id);
          if (Array.isArray(serverSearchItems)) {
            serverSearchItems = serverSearchItems.filter((a) => a.id !== id);
          }
          toast(keepFile ? '已移除产物索引（原文件保留）' : '已删除文件与记录', 'ok');
          render({ preserveFocus: false });
          fetchVault({ silent: true });
        } catch (err) {
          toast(err?.message || '删除产物失败', 'danger');
        }
      });
    });

    /* ===================== Storage Tab Events ===================== */
    hostEl.querySelectorAll('[data-art-toggle-secret]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-art-toggle-secret') || '';
        const inp = hostEl.querySelector(`#${CSS.escape(id)}`);
        if (!inp) return;
        const nextRev = !revealedSecrets.has(id);
        if (nextRev) revealedSecrets.add(id);
        else revealedSecrets.delete(id);
        inp.classList.toggle('is-revealed', nextRev);
        inp.classList.toggle('ac-secret-mask', !nextRev);
        btn.innerHTML = nextRev ? ART_ICONS.eyeOff : ART_ICONS.eye;
      });
    });

    const updateLivePathPreview = (tpl) => {
      rules.pathTemplate = tpl;
      const prev = hostEl.querySelector('#acRulePathPreview');
      if (prev) {
        const storageInfo = getStorageDisplayInfo();
        const defId = hostEl.querySelector('#acRuleDefaultTarget')?.value || rules.defaultTargetId;
        const defTarget = targets.find((t) => t.id === defId) || null;
        const base = !defTarget || isProtectedLocalTarget(defTarget) ? storageInfo.rawPath : defaultLocalRoot;
        const example = renderPreviewPathExample(tpl, defTarget, base);
        prev.textContent = `实时示例：${example}`;
        prev.title = example;
      }
    };

    hostEl.querySelector('#acRuleDefaultTarget')?.addEventListener('change', () => {
      updateLivePathPreview(hostEl.querySelector('#acRulePathTpl')?.value || rules.pathTemplate);
    });

    hostEl.querySelectorAll('[data-art-path-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tpl = btn.getAttribute('data-art-path-preset') || '';
        const inp = hostEl.querySelector('#acRulePathTpl');
        if (inp) inp.value = tpl;
        updateLivePathPreview(tpl);
        hostEl.querySelectorAll('[data-art-path-preset]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
      });
    });

    hostEl.querySelectorAll('[data-art-insert-var]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const token = btn.getAttribute('data-art-insert-var') || '';
        const inp = hostEl.querySelector('#acRulePathTpl');
        if (!inp || !token) return;
        const start = typeof inp.selectionStart === 'number' ? inp.selectionStart : inp.value.length;
        const end = typeof inp.selectionEnd === 'number' ? inp.selectionEnd : inp.value.length;
        const before = inp.value.slice(0, start);
        const after = inp.value.slice(end);
        const sep = before && !before.endsWith('/') && !before.endsWith('-') && !before.endsWith('.') ? '/' : '';
        const nextVal = `${before}${sep}${token}${after}`;
        inp.value = nextVal;
        const nextPos = (before + sep + token).length;
        inp.focus();
        try {
          inp.setSelectionRange(nextPos, nextPos);
        } catch {
          // ignore
        }
        updateLivePathPreview(nextVal);
      });
    });

    hostEl.querySelector('#acRulePathTpl')?.addEventListener('input', (e) => {
      updateLivePathPreview(e.target.value);
    });

    hostEl.querySelectorAll('[data-art-ret-days]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = Number(btn.getAttribute('data-art-ret-days') || 30);
        rules.retentionDays = d;
        const inp = hostEl.querySelector('#acRuleRetDays');
        if (inp) inp.value = String(d);
        hostEl.querySelectorAll('[data-art-ret-days]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
      });
    });

    hostEl.querySelector('#acBtnSaveArtRules')?.addEventListener('click', () => handleSaveRules('归档路径与规则已保存'));
    hostEl.querySelector('#acBtnSaveCleanupRules')?.addEventListener('click', () => handleSaveRules('定时清理策略已保存并生效'));

    hostEl.querySelector('#acBtnCleanupPreview')?.addEventListener('click', handleCleanupPreview);
    hostEl.querySelector('#acBtnCloseCleanupPreview')?.addEventListener('click', () => {
      cleanupPreview = null;
      render({ preserveFocus: true });
    });
    hostEl.querySelector('#acBtnCleanupRunAsk')?.addEventListener('click', () => {
      cleanupConfirmOpen = true;
      render({ preserveFocus: true });
    });
    hostEl.querySelector('#acBtnCleanupRunCancel')?.addEventListener('click', () => {
      cleanupConfirmOpen = false;
      render({ preserveFocus: true });
    });
    hostEl.querySelector('#acBtnCleanupRunConfirm')?.addEventListener('click', handleCleanupRun);

    // Storage target CRUD
    hostEl.querySelector('#acBtnAddTarget')?.addEventListener('click', () => {
      if (targetFormMode === 'add') {
        targetFormMode = '';
      } else {
        targetFormMode = 'add';
        targetFormEditingId = '';
        targetDraft = createEmptyTargetDraft('smb');
      }
      render({ preserveFocus: false });
    });

    hostEl.querySelector('#acBtnTgCancel')?.addEventListener('click', () => {
      targetFormMode = '';
      targetFormEditingId = '';
      render({ preserveFocus: false });
    });

    hostEl.querySelector('#acTgProto')?.addEventListener('change', (e) => {
      syncTargetDraftFromDom();
      targetDraft.protocol = e.target.value || 'local';
      render({ preserveFocus: false });
    });

    hostEl.querySelector('#acTgOpenlistAuthMode')?.addEventListener('change', (e) => {
      syncTargetDraftFromDom();
      targetDraft.authMode = e.target.value === 'password' ? 'password' : 'token';
      render({ preserveFocus: false });
    });

    hostEl.querySelector('#acBtnTgSave')?.addEventListener('click', handleSubmitTargetForm);

    hostEl.querySelectorAll('[data-tg-test]').forEach((btn) => {
      btn.addEventListener('click', () => handleTestTarget(btn.getAttribute('data-tg-test') || ''));
    });

    hostEl.querySelectorAll('[data-tg-default]').forEach((btn) => {
      btn.addEventListener('click', () => handleSetDefaultTarget(btn.getAttribute('data-tg-default') || ''));
    });

    hostEl.querySelectorAll('[data-tg-mirror]').forEach((btn) => {
      btn.addEventListener('click', () => handleToggleMirrorTarget(btn.getAttribute('data-tg-mirror') || ''));
    });

    hostEl.querySelectorAll('[data-tg-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-tg-edit') || '';
        const t = targets.find((x) => x.id === id);
        if (!t) return;
        const cfg = t.config && typeof t.config === 'object' ? t.config : {};
        targetFormMode = 'edit';
        targetFormEditingId = t.id;
        targetDraft = {
          ...createEmptyTargetDraft(t.protocol || 'local'),
          name: t.name || '',
          protocol: t.protocol || 'local',
          enabled: t.enabled !== false,
          isDefault: Boolean(t.isDefault || rules.defaultTargetId === t.id),
          rootDir: cfg.rootDir || cfg.baseDir || '',
          host: cfg.host || '',
          share: cfg.share || '',
          port: cfg.port ? String(cfg.port) : '445',
          rootPath: cfg.rootPath || cfg.subPath || '',
          domain: cfg.domain || '',
          authMode: cfg.authMode === 'password' ? 'password' : 'token',
          baseUrl: cfg.baseUrl || cfg.endpoint || '',
          rootPrefix: cfg.rootPrefix || cfg.rootPath || '',
          username: cfg.username || '',
          password: '',
          bearerToken: '',
          endpoint: cfg.endpoint || '',
          region: cfg.region || 'us-east-1',
          bucket: cfg.bucket || '',
          accessKeyId: cfg.accessKeyId || '',
          secretAccessKey: '',
          keyPrefix: cfg.keyPrefix || cfg.prefix || '',
          forcePathStyle: cfg.forcePathStyle !== false,
          uploadUrl: cfg.uploadUrl || cfg.endpoint || '',
          uploadMethod: cfg.uploadMethod || cfg.method || 'PUT',
          authHeader: '',
          publicBaseUrl: cfg.publicBaseUrl || cfg.downloadUrlTemplate || '',
        };
        render({ preserveFocus: false });
      });
    });

    hostEl.querySelectorAll('[data-tg-del-ask]').forEach((btn) => {
      btn.addEventListener('click', () => {
        confirmDeleteTargetId = btn.getAttribute('data-tg-del-ask') || '';
        render({ preserveFocus: true });
      });
    });

    hostEl.querySelectorAll('[data-tg-del-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        confirmDeleteTargetId = '';
        render({ preserveFocus: true });
      });
    });

    hostEl.querySelectorAll('[data-tg-del-confirm]').forEach((btn) => {
      btn.addEventListener('click', () => handleDeleteTarget(btn.getAttribute('data-tg-del-confirm') || ''));
    });
  }

  /* ===================== Main Render ===================== */

  function render({ preserveFocus = false } = {}) {
    if (destroyed) return;
    const activeEl = document.activeElement;
    const prevId =
      preserveFocus &&
      activeEl &&
      hostEl.contains(activeEl) &&
      activeEl.id &&
      (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')
        ? activeEl.id
        : null;
    const prevSel = prevId && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null;
    const prevTreeScroll = hostEl.querySelector('#acFeTreeScroll')?.scrollTop ?? null;
    const prevCanvasScroll = hostEl.querySelector('#acFeCanvasScroll')?.scrollTop ?? null;

    if (loadError && !allArtifacts.length && activeTab === 'vault') {
      hostEl.innerHTML = `
        <div class="ac-root ac-root-page ac-root-artifacts">
          <div class="ac-pane" style="padding:36px;text-align:center;gap:12px;align-items:center;">
            <div style="font-size:14px;font-weight:700;color:var(--danger-text);">${esc(loadError)}</div>
            <button type="button" class="ac-btn primary" id="acBtnArtRetry">重试加载</button>
          </div>
        </div>
      `;
      hostEl.querySelector('#acBtnArtRetry')?.addEventListener('click', () => fetchVault());
      return;
    }

    const tree = buildExplorerTree(allArtifacts);
    const view = activeTab === 'vault' ? computeCurrentView(tree) : null;

    const totalCount = Number(stats?.total ?? tree.totalCount);
    const totalBytes = Number(stats?.totalBytes ?? tree.totalBytes);
    const pinnedCount = Number(stats?.pinnedCount ?? tree.pinnedCount);
    const expiringSoonCount = Number(stats?.expiringSoonCount ?? 0);

    hostEl.innerHTML = `
      <div class="ac-root ac-root-page ac-root-artifacts">
        <div class="ac-artifacts-hub">
          <div class="ac-head-bar ac-artifacts-subbar">
            <div class="ac-head-left">
              <div class="ac-seg" role="tablist" aria-label="产物管理分页">
                <button type="button" class="ac-seg-btn ${activeTab === 'vault' ? 'active' : ''}" data-art-tab="vault">
                  ${ART_ICONS.package}
                  <span>产物库</span>
                  <span class="ac-tab-count mono">${totalCount}</span>
                </button>
                <button type="button" class="ac-seg-btn ${activeTab === 'storage' ? 'active' : ''}" data-art-tab="storage">
                  ${ART_ICONS.hardDrive}
                  <span>存储与清理规则</span>
                  <span class="ac-tab-count mono">${targets.length || 1}</span>
                </button>
              </div>

              <div class="ac-art-header-stats">
                <span class="ac-art-stat-chip mono" title="产物总数与总占用">${totalCount} 件 · ${esc(fmtBytes(totalBytes))}</span>
                ${
                  pinnedCount > 0
                    ? `<span class="ac-art-stat-chip is-star mono" title="已收藏产物（永久保留）">★ ${pinnedCount}</span>`
                    : ''
                }
                ${
                  expiringSoonCount > 0
                    ? `<button type="button" class="ac-art-stat-chip is-amber" id="acBtnJumpCleanup" title="点击前往定时清理面板">⏳ ${expiringSoonCount} 个将在7天内清理</button>`
                    : ''
                }
              </div>
            </div>
          </div>

          <div class="ac-tab-panel-anim ac-art-panel-fill">
            ${activeTab === 'vault' ? renderVaultTab(tree, view) : renderStorageTab()}
          </div>
        </div>
      </div>
    `;

    bindEvents(view);

    const nextTreeScroll = hostEl.querySelector('#acFeTreeScroll');
    if (nextTreeScroll && prevTreeScroll !== null) nextTreeScroll.scrollTop = prevTreeScroll;
    const nextCanvasScroll = hostEl.querySelector('#acFeCanvasScroll');
    if (nextCanvasScroll && prevCanvasScroll !== null) nextCanvasScroll.scrollTop = prevCanvasScroll;

    if (prevId) {
      const el = hostEl.querySelector(`#${CSS.escape(prevId)}`);
      if (el) {
        el.focus();
        if (typeof prevSel === 'number' && typeof el.setSelectionRange === 'function') {
          try {
            el.setSelectionRange(prevSel, prevSel);
          } catch {
            // ignore
          }
        }
      }
    }
  }

  await Promise.all([fetchVault({ silent: false }), fetchStorageAndRules()]);

  return () => {
    destroyed = true;
    if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
    if (flashTimer) clearTimeout(flashTimer);
    unbindAvatarErr?.();
    closeModal();
  };
}
