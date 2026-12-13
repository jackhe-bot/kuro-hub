# 反代与证书 OpenLucky（`openlucky`）

## 1. 简介与协议类型

- **插件 ID**：`openlucky`
- **协议类型**：`native-fullstack`
- **所属分类**：`infra`
- **默认启用**：`false`
- **功能概述**：对接 OpenLucky 反向代理控制面，提供公网/内网配对站点管理、零中断 WAF 联动切换、SSL 证书到期监测与续期策略配置、DDNS 状态查看，以及所有写操作前的本地配置快照机制。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `reverse-proxy.openlucky` | 提供反代规则增删改查、证书状态监测与配置快照能力 |
| 消费 (`consumes`) | `secret-store` | 通过 Vault 安全托管 OpenLucky 登录凭据 |
| 强依赖 (`requires`) | 无 | 按需启用 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`panel-group`（分组：`infra`）
- **主视图**：`openlucky`（显示名称：反代与证书，简称：反代证书，排序：`40`）
- **路由别名**：`reverse-proxy`、`proxy`、`certs`、`ssl`

### 首页卡片

| 卡片 ID | 标题 | 默认启用 | 槽位 (`slot`) | 尺寸 | 渲染模式 / 模板 | 刷新周期 |
| --- | --- | --- | --- | --- | --- | --- |
| `openlucky-kpi` | 反代与证书健康 | `true` | `hero-kpi` | `sm`（允许 `sm`/`md`） | `declarative` / `stat-kpi` | 60 秒（聚焦刷新） |

## 4. 配置项、环境变量与密钥（Vault）

| 配置键 (`key`) | 环境变量 (`env`) | 类型 | 必填 | Vault 托管 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `openluckyUrl` | `OPENLUCKY_URL` | `url` | 否 | 否 | OpenLucky 控制面 HTTP 地址 |
| `openluckyUsername` | `OPENLUCKY_USERNAME` | `string` | 否 | 否 | 控制面管理员账号 |
| `openluckyPassword` | `OPENLUCKY_PASSWORD` | `string` | 否 | 是（`password`） | 控制面管理员密码 |
| `openluckyPublicUrl` | `OPENLUCKY_PUBLIC_URL` | `url` | 否 | 否 | 外部面板快捷访问地址 |
| `lanAuthHeader` | `OPENLUCKY_LAN_AUTH_HEADER` | `string` | 否 | 否 | 内网受信透传头名称（默认 `X-Lan-Auth-Bypass`） |

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`openlucky`（默认关闭，兼容前缀：`openlucky_`）。
- **权限策略**：查询归属 `read`，快照/规则保存/证书续期归属 `write`，删除规则或切换 WAF 归属 `high_risk`；默认角色 `chief`、`guardian`、`operator`。
- **工具列表**：`openlucky_overview`、`openlucky_backup`、`openlucky_site_save`、`openlucky_rule_save`、`openlucky_cert_manage`、`openlucky_waf_delete`。
- **Agent 路由**：关键词「openlucky」「反代」「证书」「ssl」「ddns」优先路由至 `operator` / `guardian`。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：证书续期策略与告警记录存于 `settings` 与 `audit_logs`。
- **备份路径 (`backupPaths`)**：`['backups/openlucky/']`（保存每次写前自动快照与手工备份 JSON，随平台快照一并归档）。
- **健康检查**：`GET /api/openlucky/overview`（超时 `10000ms`）。
