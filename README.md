# Kuro Hub

> 零外部依赖的 Node.js 24 + 原生 SQLite 自托管 **微内核全插件 AI 协同与 HomeLab 控制平面**。
> 采用 **极简微内核 (`core/`) + 一等公民 Agent Harness (`core/server/agent-harness/`) + 一切能力皆插件 (`plugins/<id>/`) + 单插件独立数据库隔离 (`data/plugins/<id>/`)** 架构：内置 24 轮可控自主执行循环（原生双传输 MCP Client、`tool_search` 延迟加载、`Pre/PostToolUse` 安全脱敏 Hook、单工具 `ApprovalGate` 与两级自动 Token Compaction）、固定 5 协议多模型网关、AES-256-GCM 密钥库插件、`UnifiedScheduler` + `worker_threads` 隔离底座，以及明暗双主题 **Apple Liquid Glass** 4 插槽 Bento 首页与高容错跨平台桌面客户端。

[![Node.js](https://img.shields.io/badge/Node.js-24%2B%20(Zero%20Deps)-339933)](#一键部署)
[![Agent Harness](https://img.shields.io/badge/Agent%20Harness-MCP%20%2B%20Hooks%20%2B%2024%20Rounds-7C3AED)](#核心特性)
[![SQLite](https://img.shields.io/badge/Database-Per--Plugin%20Isolated%20SQLite-003B57)](#微内核与插件目录)
[![Security](https://img.shields.io/badge/Security-Vault%20AES--256--GCM%20%26%20CSRF-0A84FF)](#安全加固与红队防线清单)
[![License](https://img.shields.io/badge/License-MIT-blue)](LICENSE)

<p align="center">
  <img src="docs/images/home-dark.png" alt="Kuro Hub 暗夜模式首页" width="100%" />
</p>
<p align="center">
  <sub>Kuro Hub 暗夜曜石（Apple Graphite）液态玻璃首页 · 4 插槽 Bento 控制台、Chat / Panel 双工作区与实时安全健康大盘</sub>
</p>

---

## 一键部署

### Linux / macOS / NAS（自动检测 Docker Compose 或 Node.js 24 零依赖启动）

```bash
curl -fsSL https://raw.githubusercontent.com/jackhe-bot/kuro-hub/main/scripts/install.sh | bash
```

国内服务器可选加速镜像与自定义端口：

```bash
KURO_PORT=8787 KURO_APK_MIRROR=mirrors.aliyun.com \
  curl -fsSL https://raw.githubusercontent.com/jackhe-bot/kuro-hub/main/scripts/install.sh | bash
```

### Windows（PowerShell 7 / 5.1）

```powershell
irm https://raw.githubusercontent.com/jackhe-bot/kuro-hub/main/scripts/install.ps1 | iex
```

> 安装脚本会自动克隆仓库、生成随机 `WEBHOOK_SECRET` 的 `.env`、初始化 `./data` 与 `./extensions` 挂载目录（自动规避 Linux 非 root 权限问题），启动后轮询 `/livez` 探针确认就绪，默认访问地址为 `http://127.0.0.1:8787`。

---

## 微内核与插件目录

所有核心与业务能力均按独立插件目录组织，每个插件均包含独立的 `manifest.mjs` 与标准化中文 `README.md`，运行数据默认物理隔离于 `data/plugins/<plugin-id>/<plugin-id>.sqlite`（支持 `PLUGIN_DB_STORAGE_MODE=plugin-dir` 落盘至插件自身部署目录），启用后自动继承至 `McpHub` 与角色权限矩阵：

| 插件目录 | 分类 | 默认启用 | 说明与文档 |
|---|---|:---:|---|
| `plugins/vault/` | 安全底座 | ✅ | AES-256-GCM 密钥库、租约签发与 Brokered HTTP · [README](plugins/vault/README.md) |
| `plugins/model-gateway/` | AI 底座 | ✅ | 固定 5 协议模型网关、17+ 动态 Provider 预设、5 槽位路由与自适应额度面板 · [README](plugins/model-gateway/README.md) |
| `plugins/agent-chat/` | AI 协同 | ✅ | 多角色对话、收件箱、定时任务、产物库与主动管家 · [README](plugins/agent-chat/README.md) |
| `plugins/portal/` | 工作台 | ✅ | 门户服务导航与在线探活 · [README](plugins/portal/README.md) |
| `plugins/iconhub/` | 工作台 | ✅ | 自托管图标库（内置 + 可选外部引擎） · [README](plugins/iconhub/README.md) |
| `plugins/personal-notes/` | 个人空间 | ✅ | 随手记与 Markdown 导出 · [README](plugins/personal-notes/README.md) |
| `plugins/logs/` | 观测 | ✅ | 统一异常、审计与安全日志中心 · [README](plugins/logs/README.md) |
| `plugins/backup/` | 运维 | ✅ | 声明式快照备份与恢复 · [README](plugins/backup/README.md) |
| `plugins/personal-ledger/` | 个人空间 | ✅ | 往来账本（二级 PIN 锁保护） · [README](plugins/personal-ledger/README.md) |
| `plugins/pve/` | 基础设施 | ✅ | Proxmox VE 集群运维与零依赖 VNC / Web 终端 · [README](plugins/pve/README.md) |
| `plugins/vps-sub/` | 基础设施 | ✅ | VPS 探针、Clash Verge 订阅分发与规则工坊 · [README](plugins/vps-sub/README.md) |
| `plugins/mesh/` | 基础设施 | ✅ | Headscale / Tailscale 组网与 Split DNS · [README](plugins/mesh/README.md) |
| `plugins/openlucky/` | 基础设施 | ✅ | OpenLucky 反代、写前备份与 SSL 自动续订 · [README](plugins/openlucky/README.md) |
| `plugins/waf/` | 基础设施 | ✅ | ModSecurity WAF 联动与攻击异常主动感知 · [README](plugins/waf/README.md) |
| `plugins/gateway/` | 基础设施 | ✅ | Host 级透明鉴权反代网关 · [README](plugins/gateway/README.md) |
| `extensions/` | 外部扩展 | 按需 | 卷挂载自定义 / 私有插件（支持 5 种协议与可定制 Agent 主动感知源） · [接入指南](extensions/README.md) |

新插件开发模板：[标准插件脚手架](plugins/_template/README.md) · [Agent 可介入主动感知插件模板](plugins/_template-agent-source/README.md)

### 插件间通信机制

重构为微内核插件体系后，插件之间严格遵循 **零直接依赖（禁止跨插件直接 `import` 内部文件或直连对方隔离库）** 原则，统一通过以下四层受控通道通信：

| 通信通道 | 适用场景 | 承载内核模块 / 接口 | 生命周期与安全保障 |
|---|---|---|---|
| **1. 能力契约总线（同步 RPC）** | 插件间同步查询/写协同（如 `iconhub` 改写 `portal` 图标引用、`portal` 同步 `openlucky` 反代列表） | `core/server/capability-bus.mjs`（`manifest.provides` / `consumes` / `registerCapabilities()`） | 支持优先级接管与自动降级（如 Core 兜底优先级 `0`，`plugins/vault` 优先级 `100`）；插件停用时自动 `unregisterByPlugin` |
| **2. 生命周期绑定事件总线（异步 Pub/Sub）** | 松耦合广播通知、配置热更新、跨插件状态同步 | `pluginCtx.events.on / once / off / emit`（内置 `STANDARD_PLUGIN_EVENTS`） | 监听器自动归属到 `pluginId`，插件停用/卸载/删除时由 `PluginHost` 自动 `removeListenersByPlugin`，杜绝内存泄漏与脏回调；回调异常按订阅者隔离 |
| **3. 跨进程与外部插件桥接（HTTP / MCP / Webhook）** | `http-service` / `mcp-only` / `iframe-embed` 等独立进程插件、以及 AI Agent 跨插件编排 | `GET /api/plugins/capabilities`、`POST /api/plugins/:id/events`、`POST /api/plugins/:id/webhook`、`McpHub`（`/api/mcp`） | 外部事件入口强制校验管理员凭据或插件专属 Secret / HMAC-SHA256 签名，仅允许发送 `ext:<pluginId>:*` 或允许的领域标准事件（禁止伪造 `plugin:*` 内部生命周期事件）；AI 侧经 `McpHub` 统一角色权限与逐工具审批门控 |
| **4. 前端能力感知与跨视图事件** | 前端 UI 根据已启用插件/能力动态裁剪入口，跨视图联动刷新 | `GET /api/plugins/bootstrap`（`enabledPluginIds` / `capabilities`）+ 浏览器 `window` `CustomEvent` | 插件启停后广播 `kuro:plugins-updated`、`kuro:open-plugin-config` 等事件，各视图无耦合按需响应 |

**内置标准事件目录（`STANDARD_PLUGIN_EVENTS`）**：
- 宿主生命周期与配置（仅微内核可发）：`plugin:enabled`、`plugin:disabled`、`plugin:config:updated`
- 跨插件领域事件（内外部插件可发/可订阅）：`icon:updated`、`icon:deleted`、`proxy:route-changed`、`portal:services-changed`、`backup:before`、`backup:after`
- 外部插件自定义事件命名空间：`ext:<pluginId>:<eventName>`（如 `ext:my-monitor:alert-fired`）

**插件开发示例（`manifest.mjs`）**：

```js
export default {
  id: 'my-plugin',
  provides: ['my.capability'],
  consumes: ['portal-icon-refs', 'secret-store'],

  // 1) 向能力总线注册同步服务（插件停用时自动注销）
  registerCapabilities(capabilityBus, ctx) {
    capabilityBus.register('my.capability', { ping: () => 'pong' }, { pluginId: 'my-plugin', priority: 80 });
  },

  // 2) 订阅生命周期绑定事件（插件停用时自动退订，无需手写清理）
  onEnable(ctx) {
    ctx.events.on('icon:updated', ({ slug }) => {
      const portalRefs = ctx.capabilityBus.get('portal-icon-refs');
      if (portalRefs) { /* 按需响应图标变更 */ }
    });
  },
};
```

---

## 核心特性

### 0. 一等公民 Agent Harness、微内核稳定性底座与前端工程化
- **可控自主 Agent 执行环 (`core/server/agent-harness/`)**：
  - **24 轮深度工具循环 + 重复调用死循环熔断**：默认放开至 24 轮（可配），内置相同工具/参数连续调用熔断器与 UTF-8 字节级工具输出首尾折叠，防止长日志撑爆上下文或烧干模型额度。
  - **原生零依赖 MCP Client + `tool_search` 延迟按需加载**：完整支持 `stdio` 本地子进程与 `Streamable HTTP / SSE` 远端 MCP Server；工具总数超过阈值自动切换 `tool_search` + `tool_call` 按需检索，大幅节省 Tool Schema Token。
  - **`PreToolUse` / `PostToolUse` 生命周期 Hooks & 单工具 `ApprovalGate`**：内置高危破坏性命令拦截与 API Key/Bearer 凭据自动脱敏 Hook；高危工具可精确挂起单次调用（支持 `once` / `session` / `all` 放行），无需中止整个任务。
  - **两级自动 Token Compaction & 原生轮间 Steering**：超出上下文水位先零成本折叠旧工具输出，再将中段历史压缩为结构化交接摘要并保持静态 System 前缀稳定（最大化 KV Prompt Cache 命中率）；支持轮间与流式答复后直接注入用户新引导。
  - **统一 `RuntimeRegistry` 主次反转**：确立 `builtin_loop` 为一等公民默认主引擎，将远程 `dsh_worker`（支持 SSE 优先 + 自适应轮询降级，并可作为 `dsh_delegate` 工具按需调用）与 `local_acp` 温进程池统一收口为可插拔重型执行器。
- **统一微内核稳定性底座 (`core/server/`)**：
  - **`UnifiedScheduler` (`core/server/unified-scheduler.mjs`)**：统一托管后台周期任务，提供并发防重入锁、异常隔离与运行遥测快照 (`getSchedulerSnapshot()`)。
  - **`MigrationLedger` & Schema 基线 (`core/server/schema-bootstrap.mjs`)**：统一登记核心域与插件域 SQLite 表归属，可随时盘点已纳管与未纳管表资产。
  - **Node 原生 `worker_threads` 任务隔离池 (`core/server/worker-pool.mjs`)**：支持 `sqlite_readonly_query`、`gzip`/`gunzip`、`sha256` 等重任务卸载与超时自动重建，保护主事件循环中的 VNC WebSocket 与 SSE 零卡顿。
- **前端自动内容哈希与虚拟滚动**：
  - 通过 `node scripts/build-assets.mjs` 自动生成 `public/asset-manifest.json` 并在服务端动态重写 HTML 资产 `?v=<sha256>` 参数，彻底消除手工维护缓存版本号；提供零依赖可变高度虚拟滚动组件 (`public/js/components/virtual-list.js`)，保障桌面与 iPad 长对话流畅渲染。

### 1. 全链路交互式双拓扑升级
- **总览三通道空间分支架构拓扑**：采用 Apple × Ubiquiti UniFi × Cloudflare Zero Trust 风格 SVG 渲染，将家庭网络按**反代入口平面（浏览器 → OpenLucky 网关 → 服务分组胶囊）**、**代理出口平面（客户端 → Clash 订阅与 VPS 区域卫星卡，含延迟与月度配额进度条）**、**私有组网平面（客户端 → Headscale 协调中心 → Tailnet 核心节点）**三大通道清晰分流；自动按 `tailscaleIp` 绘制**跨平面云边桥接连线**并智能排布避免交叉，支持按平面聚焦、悬停全链路聚光灯（Hover Spotlight）、点击直达视图与动效暂停/恢复。
- **Headscale 角色分区与子网卫星气泡拓扑**：以 Headscale 协调中心 / DERP Core 与同心雷达环为枢纽，按设备角色自动分区排布——**左侧子网路由网关**、**右侧云端 VPS 节点（在线节点间自动渲染 `P2P WG` 直连弧线）**、**底部个人工作站与移动终端**；携带子网路由或 Exit Node 的节点向外延伸渲染**子网卫星气泡**（已审批实线绿标 `LAN <CIDR>` / `Exit Node`、待审批虚线橙标「待审」），支持按在线/路由筛选与点击定位节点卡片。

### 2. VPS 节点与 Clash Verge 订阅流量引擎
- **多协议节点纳管与一键导入**：支持 `VLESS (Reality / WS / TLS)`、`Hysteria2`、`Trojan`、`VMess` 节点管理；支持直接粘贴 `vless://`、`trojan://`、`hysteria2://`、`hy2://`、`vmess://` 链接或 Clash YAML 代理片段自动解析入库。
- **双凭据分发模式**：支持节点静态凭据（`node_static`）与按订阅独立 UUID 分发（`per_subscription`），同时支持按节点绑定 `3x-ui`、`xray-stats`、`webhook` 或 `manual` 流量同步适配器。
- **标准 Clash Verge / Mihomo 响应头**：动态下发 YAML 订阅并注入 `Subscription-Userinfo`、`Profile-Update-Interval`、`Profile-Web-Page-Url`、`X-Device-Limit`、`X-Active-Devices` 与 `Content-Disposition` 响应头，客户端自动展示已用/总流量、到期时间与设备槽位状态。
- **单订阅设备数上限与在线设备踢出**：支持为每个订阅独立设置同时允许登录/使用设备数上限（`maxDevices`，`0` 为不限制），配合全局可调的活跃判定窗口（`deviceWindowHours`，默认 24 小时，填 `0` 为持久绑定）；订阅拉取端对所有节点即时执行设备指纹门控，绑定 `3x-ui` 适配器节点时自动同步 `limitIp` 实现数据面并发限制；控制台支持查看活跃/历史设备列表、来源 IP 与客户端类型，并支持一键踢出单台设备或清空全部设备。
- **超额自动熔断与隔离分享页**：支持按流量上限或到期时间自动熔断（返回 `403` 阻断或 `200` 占位提示 YAML）；提供完全隔离的 `/share/:token` 访客状态页（展示剩余流量、允许设备数与活跃数、一键唤起 Clash Verge、下载 YAML、二维码扫码，零管理台暴露）。
- **周期性 TCP 延迟探测与月度重置**：内置无依赖 `node:net` TCP RTT 探测（离线自动写入统一异常日志）与按 `resetDay` 自动清零节点月度流量。

### 3. Tailscale / Headscale 私有组网管理与身份识别
- **跨版本兼容（Headscale v0.23 ~ v0.29+）**：统一读取用户、设备节点与 Pre-Auth Key 状态，兼容不同版本的路由字段格式。
- **自定义名与原始设备主机名对照**：卡片与详情抽屉同时清晰呈现 Headscale 自定义显示名（`givenName`，支持按 RFC 1123 MagicDNS 规范 `[a-z0-9-]` 校验重命名）与设备原始主机名（`name`），彻底杜绝重命名后无法对应物理机/虚拟机的问题。
- **全量 IP 清单与 VPS 跨模块安全关联**：后端自动通过 `tailscaleIp` 对已纳管 VPS 执行白名单只读关联（绝不暴露 VPS 密钥），为每台设备聚合展示完整 `allIps` 清单——涵盖 **Tailscale IPv4 / IPv6（含多虚拟 IP）**、**关联 VPS 公网 IP / 公网域名** 与 **子网网段（CIDR，标注已批/待审）**，支持一键复制与角色图标智能识别。
- **子网路由与出口节点审批**：可视化识别待审批路由（`pendingRoutes`）与 Exit Node（`0.0.0.0/0`、`::/0`），支持一键审批、节点重命名与移除。
- **Pre-Auth Key 安全签发**：签发可复用/临时密钥并自动生成 Linux、macOS、Windows、Docker、Subnet Router 与 Exit Node 接入命令；列表接口严格脱敏，明文密钥仅在创建瞬间返回一次且绝不写入审计日志。

### 4. OpenLucky 多表维护、WAF 零中断联动与 SSL 6 小时自动续订守护
- **Lucky 风格公网 / 内网多表维护**：支持 **公网/内网双表并行（`dual-tables`，默认）**、仅公网（`wan-only`）、仅内网（`lan-only`）、双端配对（`paired`）与分组卡片（`cards`）五种视图模式，以及平铺 / 按服务分组 / 按宿主机分组视图切换，兼顾高频运维效率与可视化双端流向编辑抽屉。
- **WAF（ModSecurity + OWASP CRS）每规则零中断联动开关**：每条反代规则可一键开启或关闭边缘 WAF 防护，无需挂载 `docker.sock`：
  - **开启 WAF**：先校验域名与真实上游（禁止注入字符与 WAF 自环）→ 先通过受控 `WAF_SYNC_URL` 写入 WAF 路由 → 再写前备份并切换 OpenLucky 规则指向 WAF 上游（避免切流瞬间 HTTP 421/502）。
  - **关闭 WAF**：从只读 `WAF_ROUTES_FILE`（或经校验的 `fallbackTarget`）反查真实后端 → 先写前备份并将 OpenLucky 规则切回直连上游 → 再通知 WAF 移除域名路由，实现双向零中断。
- **外网认证绕过头自动清理**：为外网（`default`）监听创建规则时默认置空可配置的 `OPENLUCKY_LAN_AUTH_HEADER`，防止内网免登头被外网请求伪造。
- **写前强制自动备份快照**：在执行新增/修改/删除反代规则、切换 WAF、修改证书续签开关或触发 SSL 续签前，强制导出 OpenLucky 全量配置快照落盘至 `DATA_DIR/backups/openlucky/`，**备份失败立即中止写操作**，自动滚动保留最近 30 份快照。
- **SSL 证书 6 小时自动续订守护与环形倒计时**：后台调度器每 **6 小时**自动巡检证书到期天数，对开启 `autoRenew` 且剩余天数 `<= certRenewBeforeDays`（默认 15 天，可在 `3~60` 天内配置）的证书自动先备份再触发续签，并内置单证书 **12 小时冷却期**防止触发 ACME 速率限制；前端配备 SVG 环形倒计时仪、单证书自动续签开关、全局守护策略配置与双向关联规则反查。

### 5. Proxmox VE (PVE) 五标签全控平面、零依赖 VNC 与原生 Web 终端
- **五标签个人 HomeLab 控制平面**（刻意聚焦高频个人运维，不堆砌冷门企业级集群/Ceph 干扰项）：
  - **虚拟机与容器**：支持多 PVE 主机自由切换/聚合（SQLite `pve_hosts` 表持久化，兼容 `PVE_URL` 引导回退）、卡片/列表双视图、内联可编辑 `🛡 核心保护` 锁、快捷电源操作、原生 VNC 与 LXC Shell；内置 4 子标签页单实例详情抽屉——**概览与监控**（含名称编辑与保存、PCI 直通 `hostpci` 解析、Guest Agent / 静态 IP 回退与 `1h/24h/7d/30d` 多时间范围 RRD 曲线）、**资源配置**（CPU、内存、开机自启 `onboot`、CDROM ISO 挂载、`net0` 网桥/VLAN/链路调整与磁盘在线扩容 `+NG`）、**快照管理**（含可选 `vmstate` 创建、回滚、删除）与**备份与克隆**（单机 `vzdump`、自动分配 VMID 克隆、双重校验销毁）。
  - **存储与外置盘**：内置多类型外置存储挂载向导（`SMB/CIFS`、`NFS`、`PBS`、`本地目录`）并支持远端共享自动扫描；支持存储池启停、内容类型调整与安全移除（后端硬禁止删除 `local` / `local-lvm` 内置存储）；配备存储内容浏览器（`ISO` / `CT 模板` / `备份包` / `虚拟磁盘`）并支持直接通过 URL 拉取 ISO / 模板至存储池。
  - **备份与计划**：支持按需触发单机 `vzdump` 备份、集群定时备份计划 CRUD（映射 `/cluster/backup`，支持内联启停与保留策略 `prune-backups`）以及全局备份包归档还原；还原默认安全落至集群自动分配的新 VMID，仅在显式勾选覆盖且通过核心保护锁 + 精确实例名二次校验后才允许覆盖原实例。
  - **宿主机运维**：提供宿主机 `1h/24h/7d/30d` RRD 性能曲线、只读物理磁盘 S.M.A.R.T 健康卡片、精选 7 个核心服务（`pveproxy`、`pvedaemon`、`pvestatd`、`pve-cluster`、`sshd`、`cron`、`corosync`）状态巡检与受控重启、只读 APT 更新预览与列表刷新、可点击实时任务日志流抽屉（支持中止运行中任务），以及**零依赖原生 Web 终端（宿主机 & LXC Shell）**。
- **零依赖安全 VNC 与原生 Web 终端**：前端内置纯 ES Module RFB 3.8 Canvas 客户端（`public/js/vnc-client.js`）与轻量 ANSI 终端客户端（`public/js/term-client.js`，完整支持 `termproxy` 帧协议与窗口自适应），严格满足 `script-src 'self'` CSP；后端原生 `node:tls`/`node:net` 代理（`server/vnc-proxy.mjs`）统一执行严格 CSWSH 同源校验、活跃会话 Cookie 绑定、30 秒一次性令牌与 15 分钟空闲断流，并在终端握手阶段由**服务端直接注入票据认证帧并剥离上游 `OK` 确认帧**，**API Token、VNC/Terminal Ticket 与内网 PVE 地址全程不触达浏览器**。
- **后端硬安全锁与作用域 TLS 隔离**：后端自动经 `/api2/json/access/permissions` 探测 10 项细粒度 ACL 能力动态启停按钮，同时强制执行四道防误触硬边界——**核心保护锁（`protectedVmids` + 精确实例名）**、**销毁精确名称校验**、**内置存储 `local`/`local-lvm` 删除拦截**与**7 核心服务重启白名单**；`tlsInsecure` 仅作用于单台 PVE 主机独立连接，绝不污染全局 `NODE_TLS_REJECT_UNAUTHORIZED`。总览告警中心自动汇总节点高内存水位（`>= 90%`）、存储池离线与近期失败任务。

### 6. 统一异常与安全日志中心（`security_events`）
- **跨模块异常与攻击统一汇聚**：自动聚合 **WAF 攻击拦截（ModSecurity CRS 403/400/429）**、**OpenLucky 反代 4xx/5xx 报错**、**登录暴破（429）与认证失败**、**VPS 定时探针离线**、**订阅设备/配额风控拦截** 及 **SSL 证书续签失败**；查询路径中的 `token`、`password`、`secret`、`api_key` 等敏感参数自动脱敏为 `[redacted]`。
- **分级留存铁律（7 天滚动 + 攻击/标星永久留存）**：
  - 普通异常日志与操作审计按 `logRetentionDays`（默认 **7 天**，支持 `1~30` 天调节）随启动与每 60 秒后台巡检自动滚动清理，也可在页面点击「立即清理过期」触发。
  - **网络攻击、登录暴破事件（`retention_tier = 'permanent'`）以及管理员手动标星事件（`pinned = 1`）永久留存**，数据库清理语句严格排除，永不自动删除。
- **侧边栏实时命中计数与悬停 Tip**：侧边栏「异常与安全日志」实时显示近 24 小时异常命中徽章（存在攻击拦截自动切换红标警示），鼠标悬停或键盘聚焦即弹出浮动 Tip，展示攻击拦截 / 反代异常 / 节点与登录细分计数及永久归档总数。

### 7. Apple × Google 明暗双主题、OIDC 单点登录与零依赖轻量化
- **高质感明暗双主题与物理弹簧动效**：默认 Apple Porcelain 亮色瓷白卡片风格，顶栏一键无缝切换 Apple Graphite 暗夜曜石模式（通过独立静态脚本 `/js/theme-init.js` 实现首屏零闪烁且满足严格 CSP）；配备浮动毛玻璃侧边栏、弹性滑块分段器、SVG 环形进度仪、Spotlight 命令面板（`Ctrl+K`）与顶部灵动胶囊通知。
- **零外部 npm 依赖**：后端完全基于 Node.js 原生模块（`node:http`、`node:sqlite`、`node:crypto`、`node:net`、`fetch`），前端采用无打包原生 ES Modules，容器镜像基于 `node:24-alpine` 非 root 运行。
- **多模式安全鉴权**：支持首次启动 Web 注册 / 环境变量初始化的本地管理员（`scrypt` 随机加盐 + 防爆破 IP 限速）、**OIDC / OAuth2 PKCE (S256)** 单点登录、静态 `ADMIN_TOKEN` 以及严格限定源 IP 的 `ForwardAuth` 可信反代头。

---

## 系统架构

![Kuro Hub 全栈微内核与跨平台客户端架构](docs/images/kuro-hub-architecture.svg)

> 架构全景涵盖跨平台桌面端（Electron 45 内置 Node 24 容错双模壳）与 Web / iPad PWA 入口、严格同源安全网关、`core/server/` 微内核与一等公民 Agent Harness、`UnifiedScheduler` + `worker_threads` 稳定性底座、原生 `node:sqlite` WAL + AES-256-GCM Vault，以及多协议模型网关、外部 MCP Servers、可插拔重型执行器（DSH / Local ACP）与无 `docker.sock` 的 HomeLab 控制平面。

更多前后端模块化设计、SQLite 表结构、WAF 无 `docker.sock` 联动架构与安全边界详解，请参阅 [系统架构与安全设计文档](docs/ARCHITECTURE.md)。

---

## 快速开始（5 分钟部署）

### 方式一：Docker Compose 部署（推荐）

1. 克隆仓库并准备环境变量文件：

```bash
git clone https://github.com/jackhe-bot/kuro-hub.git
cd kuro-hub
cp .env.example .env
```

2. 按需编辑 `.env`（至少修改 `WEBHOOK_SECRET`，并填写 `BASE_URL`）。若仅想快速体验完整交互界面，可直接开启演示模式：

```env
BASE_URL=http://127.0.0.1:8787
DEMO_MODE=true
WEBHOOK_SECRET=replace-with-a-random-32-char-secret
```

3. 构建并启动容器：

```bash
docker compose up -d --build
```

4. 查看健康状态并打开浏览器访问 `http://127.0.0.1:8787`：

```bash
curl http://127.0.0.1:8787/livez
```

### 方式二：Node.js 24 本地直接启动

> 环境要求：Node.js `>= 22.0.0`（推荐 **Node.js 24 LTS**，内置稳定的 `node:sqlite` 模块），无需执行 `npm install`。

```bash
cp .env.example .env
# 启动零依赖演示模式（自动注入安全 RFC 占位节点、订阅、攻击日志与模拟 Headscale/OpenLucky/WAF 后端）
DEMO_MODE=true npm start
```

Windows PowerShell 7 启动示例：

```powershell
Copy-Item .env.example .env
$env:DEMO_MODE = "true"
npm start
```

运行内置端到端测试：

```bash
npm test
```

### 关于 `DEMO_MODE=true` 零依赖体验模式

设置 `DEMO_MODE=true` 后，HomeNet Hub 无需连接真实的 Headscale、OpenLucky、WAF、Proxmox VE 或外部 VPS 即可开箱体验全部核心流程：
- 自动使用 RFC 5737 保留测试网段（`192.0.2.0/24`、`198.51.100.0/24`、`203.0.113.0/24`）与 `example.com` 占位域名初始化演示 VPS 节点、订阅、在线设备、24 小时 / 7 天流量曲线以及涵盖 10 天前永久归档攻击事件的演示安全日志。
- Headscale、OpenLucky、WAF 与 Proxmox VE 适配器自动切换为可交互的内存模拟后端，支持创建 Pre-Auth Key、审批路由、增删反代规则、每规则一键开关 WAF、触发写前快照、模拟 SSL 自动续签，以及完整体验 PVE 四标签控制平面（电源/资源配置/在线扩容/快照/克隆/销毁、外置存储挂载与 ISO 拉取、定时备份与安全还原、核心服务重启、实时任务日志、核心保护锁与原生 VNC / 交互式 Demo Web 终端）。
- **生产部署请务必将 `DEMO_MODE=false`**（默认值），避免使用演示数据。

---

## 首次启动初始化与 OIDC / Authentik 一键登录

### 首次启动初始化流程

HomeNet Hub 首次启动时若 `users` 表为空，支持以下两种管理员初始化方式：

1. **Web 交互式注册（默认推荐）**：
   - 不设置 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD`。
   - 启动服务后访问控制台，页面会自动进入首次初始化向导，设置管理员用户名（2~64 字符）与强密码（至少 8 位）后自动签发 `HttpOnly` 会话 Cookie 并进入主控台。
   - 初始化完成后，`/api/auth/setup` 接口会自动永久关闭（返回 `403`）。
2. **环境变量无人值守初始化**：
   - 首次启动前同时配置 `ADMIN_USERNAME` 与长度不少于 8 位的 `ADMIN_PASSWORD`。
   - 服务启动时自动通过 `scrypt` 哈希写入首个管理员账号并记录审计日志；后续重启若库中已有用户则自动跳过。

### OIDC / Authentik 一键登录集成指南

HomeNet Hub 内置基于 **OIDC Discovery + Authorization Code + PKCE (`S256`)** 的单点登录实现，兼容 Authentik、Authelia、Keycloak、Pocket ID 等标准 OIDC 身份提供商。

下面以 Authentik（示例域名 `sso.example.com`）与 HomeNet Hub（示例域名 `hub.example.com`）为例：

1. **在 Authentik 中创建 OAuth2/OpenID Provider 与 Application**：
   - 登录 `https://sso.example.com`，创建类型为 **OAuth2/OpenID Provider** 的提供者。
   - **Client type**：推荐 `Confidential`（同时使用 `Client Secret` + `PKCE S256`）。
   - **Redirect URIs / Origins**：添加严格回调地址：
     ```text
     https://hub.example.com/auth/oidc/callback
     ```
   - **Scopes**：勾选 `openid`、`profile`、`email`。
   - 将该 Provider 绑定至 Application（假设 slug 为 `homenet-hub`），记录 **OpenID Configuration Issuer**、**Client ID** 与 **Client Secret**。

2. **在 HomeNet Hub 的 `.env` 中配置 OIDC 参数**：

```env
BASE_URL=https://hub.example.com
OIDC_ISSUER=https://sso.example.com/application/o/homenet-hub/
OIDC_CLIENT_ID=your-oidc-client-id
OIDC_CLIENT_SECRET=your-oidc-client-secret
OIDC_REDIRECT_URI=https://hub.example.com/auth/oidc/callback
OIDC_PROVIDER_NAME=Authentik SSO
OIDC_SCOPES=openid profile email
# 强烈建议配置允许登录的用户白名单（匹配 preferred_username / email / sub，不区分大小写）
OIDC_ALLOWED_USERS=admin,admin@example.com
```

3. **重启服务验证**：
   - 访问 `https://hub.example.com`，登录页将自动展示 **「使用 Authentik SSO 登录」** 按钮。
   - 点击后携带随机 `state`、`nonce` 及 `S256` 挑战码跳转至 `sso.example.com`；回调时服务端严格校验 `state`、`id_token` 的 `nonce` / `iss` / `aud` / `exp` / `nbf`、`next` 站内路径防 Open Redirect，并核对 `OIDC_ALLOWED_USERS` 白名单后签发会话 Cookie。

> 提示：若使用反向代理（如 OpenLucky / Nginx / Caddy）在前方执行 ForwardAuth，需显式同时配置 `TRUSTED_PROXY_HEADER` 与 `TRUSTED_PROXY_IPS`。仅当直连 TCP 来源 IP 命中 `TRUSTED_PROXY_IPS` 时才会信任对应请求头及 `X-Forwarded-For` / `X-Forwarded-Host`，杜绝源 IP 与身份头伪造。

---

## Headscale、OpenLucky、WAF 与 Proxmox VE (PVE) 接入说明

### Headscale 接入（兼容 v0.23 ~ v0.29.7）

1. 在 Headscale 宿主机生成具备有效期的 API Key：

```bash
headscale apikeys create --expiration 90d
```

2. 推荐通过只读文件挂载 API Key（优于明文环境变量）：

```bash
mkdir -p ./secrets
printf '%s' 'your-generated-headscale-api-key' > ./secrets/headscale_api_key
chmod 600 ./secrets/headscale_api_key
```

3. 在 `.env` 中配置 Headscale 连接参数（并可在 `compose.yaml` 中取消 `./secrets/headscale_api_key:/run/secrets/headscale_api_key:ro` 挂载注释）：

```env
# 后端请求 Headscale API 的内网或直连地址
HEADSCALE_URL=http://10.0.0.10:8080
# 生成 tailscale up 命令时使用的公网控制面地址
HEADSCALE_CONTROL_URL=https://hs.example.com
# 生产环境优先使用密钥文件
HEADSCALE_API_KEY_FILE=/run/secrets/headscale_api_key
# 可选：若部署了 Headplane，可在界面提供直达入口
HEADPLANE_PUBLIC_URL=https://headplane.example.com
```

4. 接入后即可在 **私有组网 Mesh** 页面查看角色分区拓扑与子网卫星气泡、自定义名与原始主机名对照、全量 IP 清单（Tailscale IPv4/IPv6 + 关联 VPS 公网 IP/域名 + 子网网段）、一键审批路由并签发 Pre-Auth Key。

### OpenLucky 接入与写前强制备份机制

1. 在 `.env` 中配置 OpenLucky 网关地址与管理员凭据：

```env
# 后端访问 OpenLucky API 的地址
OPENLUCKY_URL=http://10.0.0.10:16601
OPENLUCKY_USERNAME=admin
OPENLUCKY_PASSWORD=change-me-openlucky-password
# 可选：顶部快捷跳转按钮使用的 OpenLucky 后台访问地址
OPENLUCKY_PUBLIC_URL=https://proxy.example.com
# 外网监听（default）自动置空的内网免登请求头名称
OPENLUCKY_LAN_AUTH_HEADER=X-Lan-Auth-Bypass
```

2. **强制写前自动备份快照机制（铁律）**：
   - HomeNet Hub 对 OpenLucky 执行**任何写操作**（新增/修改/删除反代规则、切换 WAF 上游、修改证书自动续签开关、触发手动或 6 小时定时证书续签）之前，均会先调用 `POST /api/v1/backup/export` 导出全量配置快照并写入 `DATA_DIR/backups/openlucky/backup-<timestamp>-<reason>.json`（权限 `0600`）。
   - **若导出或磁盘写入失败，本次写操作立即中止并报错，绝不盲改线上网关配置。**
   - 本地快照目录自动滚动保留最近 **30 份**备份，也可随时在控制台点击手动导出快照用于紧急回滚。

### ModSecurity WAF 零中断联动接入（无 `docker.sock` 受控架构）

为了遵守容器最小权限原则，HomeNet Hub **严禁挂载宿主机 `/var/run/docker.sock`**，而是通过「只读路由映射文件 + 受控宿主机同步 Hook」与边缘 ModSecurity + OWASP CRS WAF 协同：

```env
# WAF 健康检查接口与状态外链
WAF_HEALTH_URL=http://127.0.0.1:25700/healthz
WAF_PUBLIC_URL=http://127.0.0.1:25700/
# 只读挂载的 WAF 路由映射 JSON 文件：{ "cn": { "app.example.com": "http://10.0.0.10:8080" }, "home": { ... } }
WAF_ROUTES_FILE=/etc/waf/routes.json
# OpenLucky 指向 WAF 的本地入口地址（外网 default 与内网 home 各自隔离）
WAF_DEFAULT_UPSTREAM=http://127.0.0.1:25810
WAF_HOME_UPSTREAM=http://127.0.0.1:25811
# 可选：宿主机侧受控 WAF 路由同步 Hook（接收 POST upsert/remove 与 GET /logs，Bearer 鉴权）
WAF_SYNC_URL=http://127.0.0.1:25799/sync
WAF_SYNC_TOKEN=change-me-waf-sync-token
```

- **动态全量开关模式（配置 `WAF_SYNC_URL`）**：支持对任意 OpenLucky 反代规则一键开启/关闭 WAF，后端按零中断顺序调用受控同步 Hook（`Authorization: Bearer <WAF_SYNC_TOKEN>`）并校验域名与真实上游，杜绝 Nginx 配置注入与 WAF 自环；同时后台每 5 分钟通过同源 `GET /logs?hours=24` 拉取 WAF 拦截日志并永久归档至 `security_events`。
- **只读降级模式（仅配置 `WAF_ROUTES_FILE`）**：未配置 `WAF_SYNC_URL` 时，仍可在控制台识别已接入 WAF 的规则并展示真实后端，且仅允许对 `WAF_ROUTES_FILE` 中已预先登记的域名执行安全切换（`readonly-existing`）。

### Proxmox VE (PVE) 多主机全控平面、VNC 与 Web 终端接入

HomeNet Hub 支持 **Web UI 多主机动态配置（持久化至 SQLite `pve_hosts` 表）** 与 **环境变量单主机引导** 两种接入方式，无需开放 PVE 管理端口到公网。

1. **在 Proxmox VE 宿主机创建 API Token（按安全偏好任选其一）**：

   - **方案 A：最小权限细粒度自定义角色（推荐，开启 `--privsep 1`）**
     可按需仅授予基础只读/电源权限，或授予完整四标签运维所需权限集（系统自动经 `/api2/json/access/permissions` 探测能力并动态控制前端功能入口）：

```bash
# 完整运维角色（若仅需监控/电源/VNC，可自行裁剪为 Sys.Audit,VM.Audit,VM.PowerMgmt,VM.Snapshot,VM.Console,Datastore.Audit）
pveum role add HomeNetHub -privs "Sys.Audit,Sys.Console,Sys.Modify,VM.Audit,VM.PowerMgmt,VM.Snapshot,VM.Console,VM.Config.Options,VM.Config.CPU,VM.Config.Memory,VM.Config.Disk,VM.Config.CDROM,VM.Config.Network,VM.Backup,VM.Allocate,VM.Clone,Datastore.Audit,Datastore.Allocate,Datastore.AllocateSpace"
pveum user token add user@pam homenet --privsep 1
pveum aclmod / -token 'user@pam!homenet' -role HomeNetHub
```

   - **方案 B：个人 HomeLab 全管理 Token（`root@pam!homenet` / `Administrator`，开箱即用）**
     适合单人独占 HomeLab 省去细粒度 ACL 维护，一步解锁全部控制能力（包括宿主机 `termproxy` Shell 与外置存储挂载）：

```bash
# 创建与 root@pam 同权的全管理 Token（--privsep 0；或启用 --privsep 1 后显式授予 Administrator 角色）
pveum user token add root@pam homenet --privsep 0
# 若开启 --privsep 1：
# pveum aclmod / -token 'root@pam!homenet' -role Administrator
```

   > **纵深防护说明**：即便采用方案 B 的全管理 Token，HomeNet Hub 控制台也刻意**仅暴露精选个人 HomeLab 高频操作**（不暴露冷门企业级集群破坏面），并在后端强制执行四道硬安全锁：**`🛡 核心保护` 锁（保护节点关机/断电/重启/重置/挂起/回滚/销毁/覆盖还原必须二次输入精确实例名）**、**不可逆销毁精确名称校验**、**禁止删除内置存储 `local`/`local-lvm`**，以及**宿主机服务重启 7 项白名单约束**。

2. **方式 A：在 Web 控制台管理多台 PVE 主机（推荐）**：
   - 登录控制台进入 **虚拟机 PVE** 视图，点击「管理 PVE 主机」即可新增多台独立 PVE 节点/集群，逐台配置 `URL`、`API Token`、`自签名 TLS 开关`、`外链地址`、`受保护 VMID 列表` 与 `静态 IP 提示映射`，保存前支持一键连通性与 10 项 ACL 权限探测；日常亦可在实例卡片或详情抽屉直接一键切换 `🛡 核心保护` 锁。
   - 列表与接口仅展示脱敏 Token 掩码（如 `user@pam!homenet=****`），编辑主机时留空 Token 字段将自动保留原有密钥。

3. **方式 B：通过 `.env` 与只读密钥文件引导默认主机**：

```bash
mkdir -p ./secrets
printf '%s' 'user@pam!homenet=your-generated-pve-token-secret' > ./secrets/pve_api_token
chmod 600 ./secrets/pve_api_token
```

在 `.env` 中配置（生产环境优先使用 `PVE_API_TOKEN_FILE`，并在 `compose.yaml` 中挂载 `./secrets/pve_api_token:/run/secrets/pve_api_token:ro`）：

```env
PVE_URL=https://10.0.0.10:8006
PVE_API_TOKEN_FILE=/run/secrets/pve_api_token
# 仅内网自签名证书场景设为 true（作用域严格限定于 PVE 专用连接）
PVE_TLS_INSECURE=false
# 可选：PVE 原生控制台快捷外链
PVE_PUBLIC_URL=https://pve.example.com
# 核心节点保护锁：对列表中的 VMID 执行关机/断电/重启/重置/挂起/回滚/销毁/覆盖还原需二次输入精确实例名解锁
PVE_PROTECTED_VMIDS=100,101
# 可选：QEMU Guest Agent 不可用时的静态 IP 显示提示
PVE_VM_IP_HINTS=100=10.0.0.2,101=10.0.0.11
```

> 提示：当数据库 `pve_hosts` 表尚为空时，系统自动以虚拟节点 `env_default` 载入上述环境变量；一旦通过 Web UI 编辑 `env_default` 或新增其他主机，配置将自动平滑物化至 `pve_hosts` 表。若需经反向代理使用原生 VNC 或 Web 终端，请确保反代针对 `/api/pve/vnc-ws/` 与 `/api/pve/term-ws/` 正常转发 HTTP `Upgrade` / `Connection` 头部。

---

## 安全加固与红队防线清单

HomeNet Hub 默认按生产自托管暴露面完成红队安全加固，关键防线如下：

| 安全维度 | 防护机制 | 核心实现 |
| --- | --- | --- |
| **同源 CSRF 防护** | 所有变更类请求（非 `GET/HEAD/OPTIONS`）强制核验 `Origin` / `Referer` 与允许同源集合匹配，拦截 `Origin: null` 与跨站伪造；仅豁免机对机 `POST /api/webhook/usage` 及非 Cookie 显式 Token 调用 | `verifyCsrfOrigin()` (`server/http-utils.mjs`) |
| **严格 CSP 与零内联脚本** | HTML 页面强制 `script-src 'self'`、`connect-src 'self' ws: wss:`、`object-src 'none'`、`frame-src 'none'`、`frame-ancestors 'none'`、`base-uri 'self'`、`form-action 'self'`；首屏防闪烁主题逻辑抽离至 `/js/theme-init.js`；API 响应统一 `default-src 'none'` 并附带 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy`、`Permissions-Policy` | `HTML_CSP` / `API_CSP` / `SECURITY_HEADERS` (`server/http-utils.mjs`)、`public/js/theme-init.js` |
| **VNC / 终端代理防 CSWSH 劫持与凭据隔离** | WebSocket 升级（`/api/pve/vnc-ws/:token` 与 `/api/pve/term-ws/:token`）强制校验严格同源 `Origin`（拒绝缺失、`Origin: null` 与跨站源）、有效 `homenet_session` Cookie 与 30 秒一次性短时令牌（仅限浏览器会话 Cookie 签发，恒定时间绑定会话与端点类型并在升级瞬间销毁防重放）；终端认证帧 `<user>:<ticket>\n` 由服务端注入并剥离初始 `OK` 帧，15 分钟空闲断流；`PVE_API_TOKEN`、`vncTicket`/`termTicket` 与内网 `PVE_URL` 绝不下发浏览器 | `VncProxyManager` (`server/vnc-proxy.mjs`)、`routes/pve.mjs` |
| **PVE 四道后端硬安全锁与作用域 TLS 隔离** | 对 `protectedVmids` 执行破坏性电源操作、快照回滚、销毁或覆盖还原强制校验 `forceProtected=true` + 精确 `confirmVmName`（失败返 `403 protected_vm_locked`）；任何销毁均要求精确实例名；硬禁止删除内置存储 `local`/`local-lvm`；宿主机服务重启强限 7 项核心服务白名单；`tlsInsecure` 严格限定于单台 PVE 专用连接，绝不修改全局 `NODE_TLS_REJECT_UNAUTHORIZED` | `_assertProtectedLock()`、`PveAdapter` (`server/adapters/pve.mjs`)、`VncProxyManager` |
| **OIDC Open Redirect 与 `id_token` 校验** | `sanitizeNextPath()` 在登录发起与回调跳转双向阻断 `//evil.com`、`/\evil.com`、`/%5cevil.com`、外链与控制字符；`handleOidcCallback()` 严格校验 `state`、`id_token` 格式与 `nonce`、`iss`、`aud`、`exp`、`nbf`（±60s 偏移）及 Discovery 端点 URL 合法性 | `sanitizeNextPath()`、`AuthManager` (`server/auth.mjs`) |
| **路径穿越、双斜杠与点文件拦截** | 入口层拦截 `\0`、`%00`、`\`、`%5c`、`..`、`%2e%2e`，解析前折叠多斜杠防 `//api/*` 绕过，`/api/` 闸门大小写不敏感；静态资源拒绝一切 `.` 开头点文件/隐藏目录并经 `fs.realpathSync()` 阻断符号链接逃逸 | `hasForbiddenRawPath()` (`server/index.mjs`)、`serveStaticFile()` (`server/http-utils.mjs`) |
| **`TRUSTED_PROXY_IPS` 防伪造** | 仅当 TCP 直连对端 IP 精确命中 `TRUSTED_PROXY_IPS` 白名单时，才采信 `X-Forwarded-For`、`X-Real-IP`、`X-Forwarded-Host` 及 `TRUSTED_PROXY_HEADER`，防止伪造源 IP 绕过登录限速或伪造 ForwardAuth 身份 | `isTrustedProxyIp()`、`getClientIp()` (`server/http-utils.mjs`)、`authenticateRequest()` (`server/auth.mjs`) |
| **抗枚举、原型污染与注入防护** | 未知用户名登录执行恒定时间 `scrypt` 占位校验防时序枚举；登录防爆破（15 分钟 10 次失败返 `429` 并永久记入 `security_events`）；JSON/Cookie 解析剔除 `__proto__`/`constructor`/`prototype`；WAF 上游禁止 Nginx 特殊字符、内嵌凭据与自环；未登录时 `/api/auth/status` 隐藏外部链接地址 | `routes/auth.mjs`、`readJsonBody()`、`WafAdapter` |

---

## Clash Verge 订阅头、超额熔断与 Webhook 上报

### 1. 标准订阅响应头

当 Clash Verge / Mihomo 请求 `GET /sub/:token` 时，服务端会自动附带以下响应头：

```http
Content-Type: text/yaml; charset=utf-8
Profile-Update-Interval: 12
Content-Disposition: attachment; filename="homenet-sub.yaml"; filename*=UTF-8''%E4%B8%BB%E5%8A%9B%E8%AE%BE%E5%A4%87%E8%AE%A2%E9%98%85.yaml
Subscription-Userinfo: upload=13421772800; download=90409061580; total=536870912000; expire=1806537600
Profile-Web-Page-Url: https://hub.example.com/share/<token>
Cache-Control: no-store, no-cache, must-revalidate
X-Subscription-Status: active
X-Device-Limit: 3
X-Active-Devices: 1
```

客户端解析 `Subscription-Userinfo` 后，将在订阅卡片中实时显示已用流量、总配额和过期时间；`X-Device-Limit` 与 `X-Active-Devices` 实时反馈当前订阅允许的同时在线设备上限与活跃设备数；点击卡片上的网页图标可直接打开隔离的 `/share/:token` 状态页。

### 2. 超额自动熔断与设备数门控策略

当订阅已用流量（`uploadBytes + downloadBytes`）达到或超过 `quotaBytes`（且全局设置 `autoCircuitBreak` 为开启状态），或达到 `expireAt` 时：
- 订阅状态自动切换为 `exhausted` 或 `expired`，并记录审计日志；
- 若关联 VPS 节点配置了 `3x-ui` 或 `webhook` 适配器，系统将同步尽力推送禁用对应客户端 UUID 的通知；
- 若订阅设置了 `maxDevices > 0` 且在全局 `deviceWindowHours` 活跃窗口内（默认 `24` 小时，`0` 表示持久绑定）已占满设备槽位，新设备拉取 `/sub/:token` 时将触发设备数门控（`device_limit`）并写入统一异常日志中心；管理员可在控制台订阅详情抽屉的「在线设备」标签页随时调整上限或一键踢出闲置设备，绑定 `3x-ui` 适配器节点时也会同步更新 `limitIp`；
- 客户端再次拉取 `/sub/:token` 时，根据全局设置 `blockedSubBehavior`（或请求参数 `?fallback=notice`）执行两种策略之一：
  - **`reject`（默认）**：返回 `HTTP 403` JSON 错误并保留 `Subscription-Userinfo` 响应头，直接阻断拉取。
  - **`notice`**：返回 `HTTP 200` 的占位提示 YAML（节点名称展示熔断/过期原因与用量，所有流量回退 `DIRECT`），避免客户端拉取失败时保留旧节点缓存。

### 3. Webhook 流量上报接入示例

VPS 上的统计脚本、Xray 采集器或定时任务可通过 `POST /api/webhook/usage` 增量上报订阅或节点的上/下行流量（使用 `X-Webhook-Secret` 请求头进行常量时间鉴权）：

- 支持按 `subscriptionId`、`token` 或 `email` 匹配订阅，可同时传 `nodeId` 累计节点月度流量；
- 流量字段支持字节（`uploadBytes` / `downloadBytes`）或兆字节（`uploadMb` / `downloadMb`）。

```bash
curl -X POST "https://hub.example.com/api/webhook/usage" \
  -H "Content-Type: application/json" \
  -H "X-Webhook-Secret: change-me-webhook-secret" \
  -d '{
    "subscriptionId": "sub_main_demo",
    "nodeId": "node_hk_demo",
    "uploadMb": 128.5,
    "downloadMb": 1024.0
  }'
```

成功响应示例：

```json
{
  "ok": true,
  "subscription": { "...": "更新后的订阅对象" },
  "node": { "...": "更新后的节点对象" },
  "newlyExhausted": false
}
```

当 `newlyExhausted` 为 `true` 时，表示本次上报刚好触发该订阅的超额自动熔断。

---

## 环境变量完整速查表

> 与仓库根目录 [`.env.example`](.env.example) 保持 100% 同步。生产环境请将 `.env.example` 复制为 `.env` 后修改，切勿将 `.env` 提交至 Git。

| 变量名 | 默认值 / 示例 | 必填 | 说明 |
| --- | --- | --- | --- |
| `HOST` | `0.0.0.0` | 否 | HTTP 服务监听地址 |
| `PORT` | `8787` | 否 | HTTP 服务监听端口 |
| `DATA_DIR` | `./data` | 否 | SQLite 数据库（`homenet-hub.sqlite`）与 OpenLucky 快照存储根目录 |
| `BASE_URL` | `http://127.0.0.1:8787` | 推荐 | 站点对外访问基础 URL，用于生成订阅链接、`/share/:token`、CSRF 同源白名单与 OIDC 默认回调地址 |
| `DEMO_MODE` | `false` | 否 | 设为 `true` 时自动写入 RFC 占位演示数据并启用 Headscale / OpenLucky / WAF 交互式模拟后端 |
| `SESSION_TTL_HOURS` | `168` | 否 | 管理员登录会话 Cookie 有效期（小时，最小为 `1`，默认 7 天） |
| `ADMIN_USERNAME` | `admin`（未设置） | 否 | 首次启动自动初始化的管理员用户名（需与 `ADMIN_PASSWORD` 同时设置；留空则使用 Web 注册页） |
| `ADMIN_PASSWORD` | `change-me-strong-password`（未设置） | 否 | 首次启动自动初始化的管理员密码（至少 8 位；仅在 `users` 表为空时生效） |
| `ADMIN_TOKEN` | 空 | 否 | 可选静态 API 令牌，支持 `X-Admin-Token` 或 `Authorization: Bearer` 请求头用于自动化调用 |
| `OIDC_ISSUER` | `https://sso.example.com/application/o/homenet-hub/` | 否 | OIDC 身份提供商 Issuer 地址（与 `OIDC_CLIENT_ID` 同时配置时启用 OIDC） |
| `OIDC_CLIENT_ID` | `your-oidc-client-id` | 否 | OIDC 应用客户端 ID |
| `OIDC_CLIENT_SECRET` | `your-oidc-client-secret` | 否 | OIDC 应用客户端密钥（Confidential 客户端必填） |
| `OIDC_REDIRECT_URI` | `https://hub.example.com/auth/oidc/callback` | 否 | OIDC 回调地址；留空时按 `BASE_URL + /auth/oidc/callback` 自动推导 |
| `OIDC_PROVIDER_NAME` | `SSO`（示例 `Authentik SSO`） | 否 | 登录页 OIDC 按钮显示的身份提供商名称 |
| `OIDC_SCOPES` | `openid profile email` | 否 | OIDC 授权申请的 Scope 列表（空格分隔） |
| `OIDC_ALLOWED_USERS` | 空（示例 `admin,admin@example.com`） | 推荐 | 逗号分隔的 OIDC 允许用户白名单（匹配 `preferred_username`、`email` 或 `sub`；留空允许所有已认证用户） |
| `TRUSTED_PROXY_HEADER` | 空（示例 `X-Forwarded-User`） | 否 | ForwardAuth 用户名请求头（必须与 `TRUSTED_PROXY_IPS` 同时显式配置才生效） |
| `TRUSTED_PROXY_IPS` | 空（示例 `127.0.0.1,::1,10.0.0.10`） | 否 | 允许传递 ForwardAuth 头、`X-Forwarded-For`、`X-Real-IP` 与 `X-Forwarded-Host` 的直连反向代理 IP 白名单（逗号分隔） |
| `WEBHOOK_SECRET` | `change-me-webhook-secret` | 推荐 | `POST /api/webhook/usage` 接口的 `X-Webhook-Secret` 校验密钥；未设置时接口拒绝所有请求 |
| `PROBE_INTERVAL_MIN` | `15` | 否 | 后台自动 TCP 延迟探测周期（分钟，设为 `0` 关闭定时探测；`DEMO_MODE=true` 下不执行真实外网探测） |
| `HEADSCALE_URL` | 空（示例 `http://10.0.0.10:8080`） | 否 | Headscale API 访问地址；留空时 Headscale 模块回退至模拟展示模式 |
| `HEADSCALE_CONTROL_URL` | 空（示例 `https://hs.example.com`） | 否 | 生成 `tailscale up --login-server=...` 接入命令时展示的公网控制面地址 |
| `HEADSCALE_API_KEY` | 空 | 否 | Headscale Bearer API Key（生产环境优先推荐使用 `HEADSCALE_API_KEY_FILE`） |
| `HEADSCALE_API_KEY_FILE` | 空（示例 `/run/secrets/headscale_api_key`） | 否 | 存放 Headscale API Key 的只读文件路径，优先级高于 `HEADSCALE_API_KEY` |
| `HEADPLANE_PUBLIC_URL` | 空（示例 `https://headplane.example.com`） | 否 | 可选 Headplane 面板外链地址 |
| `OPENLUCKY_URL` | 空（示例 `http://10.0.0.10:16601`） | 否 | OpenLucky 后台 API 地址；留空时 OpenLucky 模块回退至模拟展示模式 |
| `OPENLUCKY_USERNAME` | 空（示例 `admin`） | 否 | OpenLucky 管理员登录用户名 |
| `OPENLUCKY_PASSWORD` | 空（示例 `change-me-openlucky-password`） | 否 | OpenLucky 管理员登录密码 |
| `OPENLUCKY_PUBLIC_URL` | 空（示例 `https://proxy.example.com`） | 否 | 可选 OpenLucky 原生控制台外链地址，配置后将在命令面板与设置页展示快捷入口 |
| `OPENLUCKY_LAN_AUTH_HEADER` | `X-Lan-Auth-Bypass` | 否 | 创建外网（`default`）反代规则并启用头清理时，自动置空的请求头名称 |
| `WAF_HEALTH_URL` | 空（示例 `http://127.0.0.1:25700/healthz`） | 否 | 边缘 WAF（ModSecurity + OWASP CRS）健康检查接口地址 |
| `WAF_PUBLIC_URL` | 空（示例 `http://127.0.0.1:25700/`） | 否 | 可选 WAF 状态/管理面板外链地址 |
| `WAF_ROUTES_FILE` | 空（示例 `/etc/waf/routes.json`） | 否 | 只读 WAF 路由映射 JSON 文件路径（用于反查经 WAF 规则的真实后端，禁止容器写盘或挂载 `docker.sock`） |
| `WAF_DEFAULT_UPSTREAM` | `http://127.0.0.1:25810` | 否 | 公网监听（`default`）启用 WAF 时 OpenLucky 指向的 WAF 入口上游地址 |
| `WAF_HOME_UPSTREAM` | `http://127.0.0.1:25811` | 否 | 内网监听（`home`）启用 WAF 时 OpenLucky 指向的 WAF 入口上游地址 |
| `WAF_SYNC_URL` | 空（示例 `http://127.0.0.1:25799/sync`） | 否 | 可选宿主机侧受控 WAF 路由同步 Hook 地址；配置后支持任意规则零中断动态开关 WAF 及拉取 `/logs` 攻击日志 |
| `WAF_SYNC_TOKEN` | 空（示例 `change-me-waf-sync-token`） | 推荐（启用 Sync 时） | 调用 `WAF_SYNC_URL` 与拉取 `/logs` 时通过 `Authorization: Bearer` 传递的鉴权令牌 |
| `PVE_URL` | 空（示例 `https://10.0.0.10:8006`） | 否 | 可选单主机引导模式的 Proxmox VE API 地址（也可直接在 Web 控制台配置多台 PVE 主机；均未配置时回退至交互演示模式） |
| `PVE_API_TOKEN` | 空（格式 `USER@REALM!TOKENID=SECRET`） | 否 | Proxmox VE API Token（生产环境优先推荐使用 `PVE_API_TOKEN_FILE`） |
| `PVE_API_TOKEN_FILE` | 空（示例 `/run/secrets/pve_api_token`） | 否 | 存放 Proxmox VE API Token 的只读文件路径，优先级高于 `PVE_API_TOKEN` |
| `PVE_TLS_INSECURE` | `false` | 否 | 仅对 PVE 自签名证书场景设为 `true`（作用域严格限定于 PVE 专用 TLS 连接，绝不影响全局证书校验） |
| `PVE_PUBLIC_URL` | 空（示例 `https://pve.example.com`） | 否 | 可选 Proxmox VE 原生 Web 控制台外链地址 |
| `PVE_PROTECTED_VMIDS` | 空（示例 `100,101`） | 否 | 逗号分隔的受保护 VMID 列表，防误触关机/断电/重启/重置/挂起/快照回滚/销毁/覆盖还原（操作需二次输入精确实例名解锁） |
| `PVE_VM_IP_HINTS` | 空（示例 `100=10.0.0.2,101=10.0.0.11`） | 否 | 可选静态 IP 显示提示映射（`VMID=IP`，逗号分隔），当 QEMU Guest Agent 不可用时作为展示兜底 |

> 附注：后端还支持内部调试开关 `ENABLE_SCHEDULER`（默认 `true`，单元测试可设为 `false` 禁用后台定时器）及 `OIDC_ENABLED` 显式开关。

---

## 开源协议与安全声明

- **开源协议**：本项目基于 [MIT License](LICENSE) 开源，允许自由使用、修改与分发。
- **安全与合规声明**：
  1. 本项目定位为个人 HomeLab / 自托管网络基础设施的可视化控制平面，用于合法合规的个人服务器运维、内网组网、边缘 WAF 联动与反向代理管理。请严格遵守所在国家与地区的法律法规。
  2. 生产部署时请务必通过 HTTPS 暴露服务，使用强随机密钥替换所有默认占位值（`WEBHOOK_SECRET`、`WAF_SYNC_TOKEN`、`ADMIN_TOKEN`、管理员密码等），坚持**不挂载 `docker.sock`** 的最小权限原则，并做好 `DATA_DIR`（含 SQLite 数据库与 OpenLucky 快照）的权限隔离与定期异地备份。
  3. 切勿将 `.env`、`*.sqlite`、`data/`、`secrets/` 或真实证书/私钥文件提交至任何公共代码仓库。
  4. 如发现潜在安全漏洞，请勿在公开 Issue 中直接披露可利用细节，建议通过私有安全渠道联系维护者协同修复。


### 2026-11-28 列表与 PVE 交互调整

异常日志和审计接口支持 `page` 与 `limit`，响应包含页码、每页条数和总数。界面支持 10/20/50 条每页；筛选变化回到首页。备份时间线等完整列表采用前端分页。PVE 新增任务日志标签，API Token 身份的任务 UPID 支持 `!`，宿主机页移除 APT 更新卡片。反代规则表显示近 24 小时按域名聚合的已采集异常次数，点击进入精确域名日志；该数值包含所有入口。具体修复状态与限制见 `docs/UI-ISSUES.md`。

### ISO 重命名（2026-11-28）

PVE 存储内容列表的 ISO 行提供「重命名」。操作修改实际文件名，拒绝覆盖重名文件，并拒绝修改仍被 VM 配置或快照引用的 ISO。名称只允许字母、数字、点、空格、括号、加号及连字符，保留 `.iso` 扩展名。其他内容类型不提供此操作。

生产环境需配置受限 SSH 通道：应用环境变量 `PVE_ISO_RENAME_HOST` 指定宿主机 IP，挂载 `/run/secrets/pve_iso_rename_key` 及 `/run/secrets/pve_iso_known_hosts`。宿主机仅授权该专用公钥运行 `scripts/pve-iso-rename.py`，authorized_keys 必须使用 `from="应用宿主机IP",restrict,command="/usr/bin/python3 /usr/local/sbin/homenet-iso-rename"`。禁止把通用 SSH 管理密钥用于此功能。未配置的宿主机返回明确错误。

辅助程序使用 `pvesm path` 解析合法卷 ID，并通过 Linux renameat2 的 NOREPLACE 模式完成原子重命名，核验 inode 与大小。测试可运行 `python3 tests/pve-iso-helper.py`（Linux，直接测试仓库中的辅助程序，不连接生产主机）。

### 原生后台代理入口

OpenLucky 原生后台和 PVE 原生面板入口分别使用 `/native/openlucky/`、`/native/pve/`。浏览器连接 HomeNet Hub，由 Node 后端访问配置的内网上游，不依赖公网管理域名。代理要求有效的 HomeNet Hub 登录；仍保留原生后台自身登录，不把应用保存的管理密码或 API Token 注入页面。上游 Cookie 的 Path 被隔离到对应代理前缀，HomeNet 会话和管理令牌不转发给上游。写请求保留 Origin/CSRF 检查，WebSocket Upgrade 同样鉴权。PVE 沿用已有 TLS 校验配置。

代理对原生页面的绝对资源路径、API及WebSocket地址作前缀适配；PVE 原生 ExtJS 页所需的 inline/eval CSP 仅应用于原生代理页面，不改 HomeNet 主界面策略。OpenLucky 的 React Router basename 适配当前打包格式，升级原生前端后需复验登录和内部导航。当前 PVE 入口对应环境变量中的默认主机。

### 审计与规则列表展示（用户最新调整）

总览近期审计统一中文动作、对象、说明、操作者与结果；桌面行高82px，手机112px，原始动作及完整说明通过详情查看。日志级别使用自定义可键盘操作的菜单。日志页不再显示异常目标排行及响应状态分布区域。

反代双表将服务名称与域名分列，取消行内仅公网/仅内网标签。WAF始终使用28px盾牌按钮，开启时变绿；服务地址保持真实上游文本，不附加WAF前缀或图标。新增列的表头、分组背景和规则行采用相同最小宽度，窄屏使用响应式卡片排列。

### 全站表格、分页与下拉控件统一（2026-11-28）

普通表格使用统一表头、64px标准行高与操作对齐；审计列表统一中文动作和单行摘要，完整记录在详情中查看。PVE紧凑表长名称省略、资源数值不换行，宽表在容器内横向滚动。

全站单选下拉统一主题、选中态、键盘操作和菜单定位，保留原表单数据源；支持动态新增表单和禁用选项。列表统一10/20/50条分页，覆盖虚拟机、备份归档、备份计划、接入密钥、证书及反代其他展示视图。筛选切换复位页码，分页后隐藏无当前记录的规则分组。

PVE卡片、紧凑表的更多菜单和VNC弹窗备用原生入口也统一经过 `/native/pve/` 后端代理。

### 控制台正常关闭（2026-11-29）

PVE VNC/终端与原生后台 WebSocket 转发在正常 EOF/关闭时先发送 FIN、排空待发送帧，2秒后才执行兜底清理；协议或连接错误仍立即关闭。验收客户端发送 RFC6455 正常关闭帧，避免测试主动销毁连接制造假断线。

### 手动清理异常列表（2026-11-29）

「手动清理」提供两个范围：**当前筛选的异常**，或**全部反代访问日志**。后者不限时间、域名，包含 HTTP 101、401、404、502 等普通记录，无需等到过期；仍先预览数量再确认。

异常与安全日志页顶部新增「手动清理」。按当前时间、分类、域名、级别、搜索及留存筛选预览清理条数，确认后移出普通异常；不受当前分页限制，每批最多检查10000条。预览固定记录ID，随后到达的新故障不包含在本次操作中。攻击、永久和标星记录在执行时再次校验并跳过，操作审计不在清理范围。

清理使用clear标记，列表、KPI、侧边栏和反代命中数同步排除；原始记录继续遵循原保留周期。另保存紧凑的去重散列，防止原记录过期后又从上游导入。同类型的新事件使用新去重键，仍正常显示；后续升级为安全攻击的记录不会被旧清理标记压制。API为POST /api/logs/clear-preview和POST /api/logs/clear，沿用登录及CSRF保护。


## 开发、测试与发布

推荐 Node.js 24、Linux。应用运行无 npm 外部依赖；辅助程序测试需要 Python 3 和 PyYAML。

```sh
# 更新前端静态资源内容哈希清单（生成 public/asset-manifest.json，无需手工改 ?v=）
node scripts/build-assets.mjs

# 运行全部单元测试与核心微内核回归
npm test
node --test tests/agent-harness.test.mjs tests/agent-harness-v2.test.mjs tests/core-platform-infra.test.mjs tests/frontend-infra.test.mjs

# 辅助脚本测试与本地镜像构建
python3 -m pip install -r requirements-test.txt
npm run test:python
docker build -t kuro-hub:local .
```

`npm test` 自动发现全部 `tests/*.test.mjs` 单元回归，再运行 11 组 E2E；Python 入口覆盖所有辅助程序测试及 ISO 文件安全检查。测试使用临时数据库和模拟上游，不需要生产密码，不执行在线服务升级。Linux 是 CI 验收平台；Windows 部分测试存在 SQLite 文件清理和 POSIX 系统调用限制。

GitHub Actions 在 push 和 pull request 时执行同一套回归及镜像构建。CI 不自动部署、不需要生产 secrets。代码修改仍须部署才生效：先备份持久数据并确认测试通过，在部署目录执行 `docker compose up -d --build`，再检查 `/healthz`、登录和对应功能。不要删除 `data/` 或以空数据库覆盖线上数据库。

- [部署与辅助通道](docs/DEPLOYMENT.md)
- [本次整合范围与验收](docs/RELEASE-20261129.md)
- [规则模板](docs/RULE-TEMPLATES.md)、[Clash 分流](docs/CLASH-ROUTING.md)、[订阅流量](docs/SUBSCRIPTION-TRAFFIC.md)
- [Mesh 分流](docs/MESH-ROUTING.md)、[PVE 资源数据](docs/PVE-RESOURCE-USAGE.md)
