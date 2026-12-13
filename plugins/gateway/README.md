# 服务网关 Service Gateway（`gateway`）

## 1. 简介与协议类型

- **插件 ID**：`gateway`
- **协议类型**：`native-fullstack`
- **所属分类**：`infra`
- **默认启用**：`false`
- **功能概述**：Kuro Hub 内置的服务级反向代理与统一登录网关，可将内网 Web 应用透明映射至统一入口，支持 WebSocket 转发、受信代理头校验以及与 `portal`/`openlucky` 的协同管理。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `service-gateway` | 向平台与插件提供统一 HTTP/WS 代理路由转发与访问控制 |
| 消费 (`consumes`) | 无 | 独立网络网关模块 |
| 强依赖 (`requires`) | 无 | 按需启用 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`hidden`（不在一级侧栏单独占用 Tab，统一通过 `portal` / `openlucky` 或系统设置进行路由维护）。

### 首页卡片

| 卡片 ID | 标题 | 默认启用 | 槽位 (`slot`) | 尺寸 | 渲染模式 / 模板 | 刷新周期 |
| --- | --- | --- | --- | --- | --- | --- |
| `gateway-traffic` | 网关请求趋势 | `false` | `main-left` | `md`（允许 `sm`/`md`/`lg`） | `declarative` / `sparkline-chart` | 30 秒（聚焦刷新） |

## 4. 配置项、环境变量与密钥（Vault）

| 配置键 (`key`) | 环境变量 (`env`) | 类型 | 必填 | Vault 托管 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `upstreamUrl` | `GATEWAY_UPSTREAM_URL` | `url` | 否 | 否 | 默认兜底回源上游地址 |
| `lanAutologinUrl` | `LAN_AUTOLOGIN_URL` | `url` | 否 | 否 | 可选内网自动登录衔接 URL |
| `sessionCookieDomain` | `SESSION_COOKIE_DOMAIN` | `string` | 否 | 否 | 跨子域共享会话的 Cookie 域（如 `.example.com`） |

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`gateway`（默认关闭，兼容前缀：`gateway_`）。
- **权限策略**：变更操作归属 `high_risk` 作用域，默认仅授权 `operator` 角色，输出上限 `8000` 字符。
- **工具列表**：
  - `gateway_routes_list`（只读）：查看当前生效的全部网关路由规则。
  - `gateway_route_manage`（高危）：创建、编辑或删除代理路由条目。
- **Agent 路由**：关键词「网关」「gateway」「代理路由」「转发」优先分派给 `operator` / `guardian`。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：`gateway_routes`。
- **备份路径 (`backupPaths`)**：无独立目录（随核心 SQLite 数据库一并备份）。
- **健康检查**：`GET /api/gateway/routes`（超时 `5000ms`）。
