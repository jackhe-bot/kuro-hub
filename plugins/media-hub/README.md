# 影音中枢（Media Hub）

**影音中枢**是 Kuro Hub 的原生全栈（`native-fullstack`）内置插件，将家庭影音常见组件统一编排为单一控制面与 AI 管家工具集，兼顾 **零 Passkey 泄露**、**单端熔断隔离** 与 **45s 异步下载主动汇报**。

## 核心能力

1. **影视发现与全网检索**
   - `media__discover_search`：支持 TMDB（绑定 `vault://tmdb_api`）与免密公开源降级检索，获取准确片名、年份、TMDB ID 与本地代理签名海报。
   - `media__web_search`：默认开箱启用 L0 免密公开源；按需接入 SearXNG / Tavily / Brave / Custom 升级至 L1；必要时引导 DSH 执行 L2 深度网页查证。
2. **全屋库存并发查重**
   - `media__inventory_check` 通过 `Promise.allSettled` 并发查询 **Emby 媒体库**、**MoviePilot 订阅与历史**、**qBittorrent 在途队列** 与 **OpenList 挂载网盘**。
   - 内置 90s 短 TTL 缓存、3.5s 单端超时保护与 SQLite 熔断器，任何单端离线均优雅降级，不拖慢整体响应。
3. **MoviePilot 零 Passkey 寻源与安全下单**
   - 自动适配 MoviePilot V1 / V2 协议端点。
   - `media__mp_torrents_search` 绝不向 LLM 返回含 PT Passkey 的原始下载链接，仅将原始条目暂存于本地 15 分钟短缓存并返回 `cacheSessionId + resultRef`（如 `mp_res_1`）。
   - `media__download_dispatch` 仅凭引用句柄在服务端闭环下单，并自动登记至 `download_watch_tasks`。
4. **qBittorrent 队列管控与 45s 主动管家**
   - 内置单飞重登（Single-flight Relogin）并在检测到 `Fails.` 时立即止损，避免触发 WebUI 封禁 IP。
   - 后台定时巡检器每 **45 秒** 对账下载进度：下载完成自动快检 Emby 入库状态并推送管家收件箱；连续 **45 分钟** `stalledDL` 零速自动发出死种预警；`error` / `missingFiles` 即时告警；所有通知均经原子去重，不重复刷屏。

## 接入与凭据配置

非敏感服务地址请在 **影音中枢 → 连接配置** 或 **插件中心** 填写；全部敏感凭据统一交由 Kuro Hub **Vault 密钥库** 加密托管，不在插件配置表或前端回显明文：

| 服务端点 | 非敏感配置项 | Vault 密钥键名（`vault://`） |
| --- | --- | --- |
| TMDB 影视发现 | — | `vault://tmdb_api` |
| 全网检索扩展（L1） | `webSearchProvider` / `searxngUrl` / `webSearchCustomUrl` | `vault://media_websearch_api_key` |
| MoviePilot（V1/V2） | `mpUrl` | `vault://media_mp_token` |
| qBittorrent WebUI | `qbUrl` / `qbUsername`（默认 `admin`） | `vault://media_qb_password` |
| Emby 媒体服务器 | `embyUrl` | `vault://media_emby_api_key` |
| OpenList / AList | `openlistUrl` | `vault://media_openlist_token` |

## MCP 工具与权限矩阵

插件在命名空间 `media` 下暴露 **8 个正交精简工具**（默认授权 `chief` / `researcher` / `operator`）：

| 工具名 | 风险等级 | 审批策略 | 权限说明 |
| --- | --- | --- | --- |
| `media__discover_search` | `low` | `auto` | 全角色只读 |
| `media__web_search` | `low` | `auto` | 全角色只读 |
| `media__inventory_check` | `low` | `auto` | 全角色只读 |
| `media__mp_torrents_search` | `low` | `auto` | 全角色只读（零 Passkey 输出） |
| `media__endpoints_health` | `low` | `auto` | 全角色只读（仅提示缺失键名） |
| `media__mp_subscribe_manage` | `medium` | `confirm` | `list` 只读；`add` / `delete` 拦截 `researcher` |
| `media__qb_queue_control` | `medium` | `confirm` | `list` 只读；`pause` / `resume` / `delete` 拦截 `researcher` |
| `media__download_dispatch` | `high` | `confirm` | 仅写角色可调用；`raw_magnet_to_qb` 附高危提示 |
