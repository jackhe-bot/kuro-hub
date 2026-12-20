/**
 * Kuro Hub 内置插件：影音中枢（Media Hub）
 *
 * 聚合 TMDB/豆瓣影视发现、WebSearch（L0 免密 + L1 扩展）、MoviePilot V1/V2 寻源订阅、
 * qBittorrent 队列管控、Emby 媒体库查重、OpenList 网盘检索与 45s 异步下载主动汇报管家。
 */

import {
  ensureMediaHubSchema,
  listActiveWatchTasks,
  MEDIA_CHAT_SCHEMA_SQL,
  MEDIA_HUB_SCHEMA_SQL,
} from './server/store.mjs';
import { createQbClient } from './server/adapters/qbittorrent.mjs';
import { listEmbyRecent } from './server/adapters/emby.mjs';
import {
  createMediaHubMcpTools,
  formatSpeed,
  getPluginDbSafe,
  MEDIA_HUB_DEFAULT_CONFIG,
  readMediaHubConfig,
  resolveAllMediaSecrets,
} from './server/mcp-tools.mjs';
import { handleMediaHubRoutes } from './server/routes.mjs';
import { runMediaDownloadWatcher } from './server/watcher-job.mjs';

const ACTIVE_QB_STATES = new Set([
  'downloading',
  'forceddl',
  'metadl',
  'stalleddl',
  'allocating',
  'checkingdl',
  'queueddl',
  'error',
  'missingfiles',
]);

async function fetchMediaHubQueueWidget(pluginCtx) {
  const cfg = readMediaHubConfig(pluginCtx);
  const secrets = resolveAllMediaSecrets(pluginCtx);

  // 1. 优先展示 qBittorrent 活跃下载 / 异常任务（支持局域网免密白名单）
  if (cfg.qbUrl) {
    try {
      const qb = createQbClient({
        baseUrl: cfg.qbUrl,
        username: cfg.qbUsername || 'admin',
        password: secrets.media_qb_password || '',
      });
      const raw = await qb.listTorrents({ filter: 'all', limit: 30 });
      const torrents =
        raw?.ok === false
          ? []
          : Array.isArray(raw)
            ? raw
            : Array.isArray(raw?.items)
              ? raw.items
              : Array.isArray(raw?.torrents)
                ? raw.torrents
                : [];
      const active = torrents
        .filter((t) => {
          const st = String(t?.state || '').toLowerCase();
          return ACTIVE_QB_STATES.has(st) || (Number(t?.progress) < 1 && Number(t?.dlspeed) > 0);
        })
        .sort((a, b) => Number(b?.dlspeed || 0) - Number(a?.dlspeed || 0))
        .slice(0, 6);

      if (active.length > 0) {
        return {
          items: active.map((t) => {
            const st = String(t?.state || '').toLowerCase();
            const pct = Math.round(Math.min(1, Math.max(0, Number(t?.progress) || 0)) * 100);
            const isErr = st === 'error' || st === 'missingfiles';
            const isStalled = st === 'stalleddl' && Number(t?.dlspeed || 0) <= 0;
            return {
              title: String(t?.name || '下载任务').slice(0, 64),
              subtitle: isErr
                ? `状态异常 (${t.state})`
                : isStalled
                  ? `0 速等待中 · ${pct}%`
                  : `下载中 · ${formatSpeed(t?.dlspeed || 0)}`,
              value: `${pct}%`,
              status: isErr ? 'danger' : isStalled ? 'warn' : 'ok',
            };
          }),
        };
      }
    } catch {
      // qB 暂不可达时优雅降级到 Emby 最近入库或追踪表
    }
  }

  // 2. 空闲时展示 Emby 最近入库影视
  if (cfg.embyUrl && secrets.media_emby_api_key) {
    try {
      const rawRecent = await listEmbyRecent({
        baseUrl: cfg.embyUrl,
        apiKey: secrets.media_emby_api_key,
        limit: 6,
        baseDir: String(pluginCtx?.storage?.baseDir || '').trim(),
      });
      const recent =
        rawRecent?.ok === false
          ? []
          : Array.isArray(rawRecent)
            ? rawRecent
            : Array.isArray(rawRecent?.items)
              ? rawRecent.items
              : [];
      if (recent.length > 0) {
        return {
          items: recent.slice(0, 6).map((it) => {
            const name = String(it?.title || it?.seriesName || it?.name || it?.Name || '新入库影视').slice(0, 64);
            const yr = it?.year || it?.ProductionYear ? `${it.year || it.ProductionYear}` : '已就绪';
            return {
              title: name,
              subtitle: `Emby 媒体库最近入库 (${String(it?.mediaType || it?.type || 'Media')})`,
              value: String(yr),
              status: 'ok',
            };
          }),
        };
      }
    } catch {
      // ignore Emby fallback error
    }
  }

  // 3. 若有活跃本地追踪记录则展示
  const db = getPluginDbSafe(pluginCtx);
  if (db) {
    try {
      const tasks = (listActiveWatchTasks(db) || []).slice(0, 5);
      if (tasks.length > 0) {
        return {
          items: tasks.map((t) => {
            const st = String(t?.currentState || t?.status || 'downloading').toLowerCase();
            const pct = Math.round(Math.min(1, Math.max(0, Number(t?.meta?.progress ?? t?.progress) || 0)) * 100);
            return {
              title: String(t?.title || t?.taskKey || '追踪任务').slice(0, 64),
              subtitle: st === 'stalled' ? '疑似死种，建议暂停重搜' : st === 'error' ? '下载异常' : '45s 管家追踪中',
              value: `${pct}%`,
              status: st === 'error' ? 'danger' : st === 'stalled' ? 'warn' : 'info',
            };
          }),
        };
      }
    } catch {
      // ignore
    }
  }

  // 4. 未配置或全空闲时的优雅引导项
  const anyConfigured = Boolean(cfg.mpUrl || cfg.qbUrl || cfg.embyUrl || cfg.openlistUrl);
  if (!anyConfigured) {
    return {
      items: [
        {
          title: '尚未接入家庭影音服务',
          subtitle: '点击卡片前往影音中枢，填写 MoviePilot / qBittorrent / Emby 地址并绑定 Vault 凭据',
          value: '去配置',
          status: 'info',
        },
      ],
    };
  }

  return {
    items: [
      {
        title: '当前无进行中的下载任务',
        subtitle: '可在对话中直接让管家找片、查重并一键订阅下载',
        value: '空闲',
        status: 'ok',
      },
    ],
  };
}

export default {
  schemaVersion: 2,
  id: 'media-hub',
  version: '1.0.0',
  protocol: 'native-fullstack',

  name: '影音中枢',
  shortName: '影音',
  description:
    '家庭影音全链路控制面：整合 TMDB/豆瓣发现、MoviePilot V1/V2 寻源订阅、qBittorrent 队列管控、Emby 媒体库查重、OpenList 检索与 45s 异步下载主动汇报。',
  category: 'personal',
  tone: 'indigo',
  defaultEnabled: true,

  provides: ['media.hub', 'media.inventory', 'media.downloader'],
  consumes: ['secret-store'],
  requires: [],

  storage: {
    mode: 'data-root',
  },

  migrations: [
    {
      version: 1,
      name: 'init_media_hub_schema',
      sql: MEDIA_HUB_SCHEMA_SQL,
    },
    {
      version: 2,
      name: 'init_media_chat_sessions',
      sql: MEDIA_CHAT_SCHEMA_SQL,
    },
  ],

  defaultConfig: { ...MEDIA_HUB_DEFAULT_CONFIG },

  // 严禁在 configSchema 中声明任何密码 / Token 明文字段；全部敏感凭据均由 Vault 托管！
  configSchema: [
    {
      key: 'mpUrl',
      label: 'MoviePilot 服务地址',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '例如 http://192.168.1.10:3000（自动适配 V1 / V2 API；Token 请在影音中枢或密钥库绑定 vault://media_mp_token）。',
    },
    {
      key: 'qbUrl',
      label: 'qBittorrent WebUI 地址',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '例如 http://192.168.1.10:8080（若开启局域网免密白名单，密码留空即可；否则请绑定 vault://media_qb_password）。',
    },
    {
      key: 'qbUsername',
      label: 'qBittorrent 用户名',
      type: 'string',
      required: false,
      secret: false,
      default: 'admin',
      description: 'qBittorrent WebUI 登录用户名，默认 admin。',
    },
    {
      key: 'embyUrl',
      label: 'Emby 服务地址',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '例如 http://192.168.1.10:8096（API Key 请绑定 vault://media_emby_api_key）。',
    },
    {
      key: 'embyPublicUrl',
      label: 'Emby 外部/观影跳转地址',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '可选：用于从海报墙和影片详情直达 Emby 播放页的浏览器访问地址；留空时默认复用 embyUrl。',
    },
    {
      key: 'fnosMediaUrl',
      label: '飞牛影视观影地址',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '可选：飞牛 NAS 影视入口地址（例如 http://192.168.1.10:5666/v/），用于在海报墙一键跳转播放。',
    },
    {
      key: 'openlistUrl',
      label: 'OpenList / AList 地址',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '可选网盘挂载服务地址（Token 请绑定 vault://media_openlist_token）。',
    },
    {
      key: 'openlistPublicUrl',
      label: 'OpenList 外链观影地址',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '可选：115 网盘 / OpenList 文件浏览器跳转基址；留空时默认复用 openlistUrl。',
    },
    {
      key: 'webSearchProvider',
      label: '全网影视检索后端',
      type: 'select',
      required: false,
      secret: false,
      default: 'auto',
      options: [
        { value: 'auto', label: '自动（L0 免密 + 已配置 L1 优先）' },
        { value: 'l0_only', label: '仅 L0 免密公开源' },
        { value: 'searxng', label: 'SearXNG（自建元搜索）' },
        { value: 'tavily', label: 'Tavily API（需绑定 vault://media_websearch_api_key）' },
        { value: 'brave', label: 'Brave Search API（需绑定 vault://media_websearch_api_key）' },
        { value: 'custom', label: '自定义检索端点' },
      ],
      description: '控制 media__web_search 的检索通道策略，默认 auto 开箱即用。',
    },
    {
      key: 'searxngUrl',
      label: 'SearXNG 实例地址',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '当使用 SearXNG 检索时填写，例如 http://192.168.1.10:8888。',
    },
    {
      key: 'webSearchCustomUrl',
      label: '自定义 WebSearch 端点 URL',
      type: 'url',
      required: false,
      secret: false,
      default: '',
      description: '当 webSearchProvider 选为 custom 时使用的 HTTP 搜索接口地址。',
    },
  ],

  routePrefixes: ['/api/media-hub'],
  handleRoute: handleMediaHubRoutes,

  async healthCheck(pluginCtx) {
    const cfg = readMediaHubConfig(pluginCtx);
    const db = getPluginDbSafe(pluginCtx);
    let activeTasks = 0;
    if (db) {
      ensureMediaHubSchema(db);
      activeTasks = (listActiveWatchTasks(db) || []).length;
    }
    const configuredCount = [cfg.mpUrl, cfg.qbUrl, cfg.embyUrl, cfg.openlistUrl].filter(Boolean).length;
    return {
      ok: true,
      status: 'healthy',
      detail: `endpoints=${configuredCount}/4, activeWatchTasks=${activeTasks}`,
    };
  },

  nav: {
    zone: 'panel-group',
    group: 'personal',
    items: [
      {
        viewId: 'media-hub',
        name: '影音中枢',
        shortName: '影音',
        order: 40,
        aliases: ['media', 'movies', 'moviepilot', 'emby'],
        icon: { type: 'lucide', value: 'clapperboard', tone: 'indigo' },
        badge: { type: 'count', sourceEndpoint: '/api/media-hub/badge' },
        render: {
          mode: 'native-esm',
          entry: '/plugin-assets/media-hub/view.js',
          styles: ['/plugin-assets/media-hub/style.css'],
        },
      },
    ],
  },

  homeWidgets: [
    {
      id: 'media-hub-queue',
      title: '影音传输与追剧动态',
      description: '实时展示 qBittorrent 下载速率/进度或 Emby 最近入库动态。',
      renderMode: 'template-card',
      template: 'status-list',
      clickTargetView: 'media-hub',
      defaultEnabled: true,
      slot: 'main-right',
      order: 65,
      size: 'md',
      allowedSizes: ['sm', 'md', 'lg'],
      refresh: { intervalSec: 20, manual: true },
      fetchData: fetchMediaHubQueueWidget,
    },
  ],

  jobs: [
    {
      id: 'media-download-watcher',
      intervalMs: 45000,
      runOnBoot: false,
      run: runMediaDownloadWatcher,
    },
  ],

  mcp: {
    enabledByDefault: true,
    mode: 'in-process',
    namespace: 'media',
    maxOutputChars: 8000,
    systemHint:
      '用于家庭影音找片、全屋库存查重、MoviePilot PT 寻源/订阅与 qBittorrent 队列管控。找片/下单前必须先调用 media__inventory_check 查重；PT 寻源仅返回脱敏 resultRef，严禁索要或输出任何 PT Passkey/Token 明文；下发下载、增删订阅、队列控制等写操作均需经用户确认。',
    policy: {
      scopeKey: 'plugin:media-hub',
      defaultRoles: ['chief', 'researcher', 'operator'],
      defaultApprovalMode: 'auto',
    },
    tools: createMediaHubMcpTools(),
  },

  agent: {
    proactiveSource: null,
    inboxActions: [
      {
        id: 'media_view_completed',
        label: '前往影音中枢查看入库',
        description: '核对 Emby 媒体库入库与全屋影视库存状态',
        toolName: 'media__inventory_check',
        confirmRequired: false,
        tone: 'teal',
      },
      {
        id: 'media_pause_and_research',
        label: '暂停异常任务并重搜',
        description: '暂停死种或异常种子并准备通过 MoviePilot 重新寻源',
        toolName: 'media__qb_queue_control',
        confirmRequired: true,
        tone: 'amber',
      },
    ],
    routing: {
      preferredRoles: ['chief', 'researcher', 'operator'],
      keywords: [
        '影音',
        '电影',
        '剧集',
        '追剧',
        '美剧',
        '动漫',
        '下载',
        'moviepilot',
        'qbittorrent',
        'emby',
        'openlist',
        'tmdb',
        '豆瓣',
        'pt',
        '磁力',
      ],
    },
  },

  backupPaths: [],
};
