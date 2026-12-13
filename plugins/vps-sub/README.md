# 订阅与规则 VPS Sub（`vps-sub`）

## 1. 简介与协议类型

- **插件 ID**：`vps-sub`
- **协议类型**：`native-fullstack`
- **所属分类**：`infra`
- **默认启用**：`false`
- **功能概述**：统一纳管多云 VPS 节点、自动探针测速、月度流量配额采集（含 Webhook 上报与云商适配）、Clash 订阅动态拼装、拉取设备审计以及分流规则工坊。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `vps.nodes`、`clash.subscriptions` | 节点健康/流量指标源与动态订阅生成引擎 |
| 消费 (`consumes`) | `secret-store` | 通过 Vault 托管云厂商查询 API Key 与 Webhook 密钥 |
| 强依赖 (`requires`) | 无 | 按需启用 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`panel-group`（分组：`infra`）
- **主视图**：`vps-sub`（显示名称：订阅与规则，简称：订阅规则，排序：`20`）
- **路由别名**：`vps`、`subscriptions`、`rules`、`clash`

### 首页卡片

| 卡片 ID | 标题 | 默认启用 | 槽位 (`slot`) | 尺寸 | 渲染模式 / 模板 | 刷新周期 |
| --- | --- | --- | --- | --- | --- | --- |
| `vps-kpi` | VPS 与订阅状态 | `true` | `hero-kpi` | `sm`（允许 `sm`/`md`） | `declarative` / `stat-kpi` | 60 秒（聚焦刷新） |

## 4. 配置项、环境变量与密钥（Vault）

| 配置键 (`key`) | 环境变量 (`env`) | 类型 | 必填 | Vault 托管 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `webhookSecret` | `WEBHOOK_SECRET` | `string` | 否 | 是（`token`） | 节点流量上报 Webhook 鉴权密钥 |
| `probeIntervalMin` | `PROBE_INTERVAL_MIN` | `number` | 否 | 否 | 节点自动探针巡检周期（分钟），默认 `15` |

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`vps_sub`（默认关闭，兼容前缀：`vps_`、`subscriptions_`、`rules_`）。
- **权限策略**：查询工具归属 `read`，增改工具归属 `write`，删除/吊销操作归属 `high_risk`；默认授权角色 `chief`、`operator`。
- **工具列表**：`vps_nodes_list`、`subscriptions_list`、`rules_list`、`vps_node_manage`、`subscription_manage`、`rule_manage`、`vps_sub_admin`。
- **Agent 路由**：关键词「vps」「订阅」「clash」「节点」「流量」「分流规则」优先路由至 `operator` / `chief`。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：`vps_nodes`、`subscriptions`、`subscription_devices`、`traffic_samples`、`rule_groups`、`rule_templates`。
- **备份路径 (`backupPaths`)**：无独立目录（全部随核心 SQLite 数据库一并备份）。
- **健康检查**：`GET /api/vps/nodes`（超时 `8000ms`）。
