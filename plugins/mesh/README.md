# 组网 Mesh（`mesh`）

## 1. 简介与协议类型

- **插件 ID**：`mesh`
- **协议类型**：`native-fullstack`
- **所属分类**：`infra`
- **默认启用**：`false`
- **功能概述**：对接自托管 Headscale / Tailscale 控制面，提供设备在线状态拓扑、子网路由与出口节点审批、节点分流策略校验预览、Split DNS 配置及 Pre-Auth Key 全生命周期管理。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `mesh.headscale` | 提供私有 Overlay 组网拓扑查询与路由控制能力 |
| 消费 (`consumes`) | `secret-store` | 通过 Vault 托管 Headscale API Key 与可选 DNS SSH 密钥 |
| 强依赖 (`requires`) | 无 | 按需启用 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`panel-group`（分组：`infra`）
- **主视图**：`mesh`（显示名称：组网 Mesh，简称：组网，排序：`30`）
- **路由别名**：`headscale`、`tailscale`、`vpn`

### 首页卡片

| 卡片 ID | 标题 | 默认启用 | 槽位 (`slot`) | 尺寸 | 渲染模式 / 模板 | 刷新周期 |
| --- | --- | --- | --- | --- | --- | --- |
| `mesh-kpi` | Mesh 组网拓扑 | `true` | `hero-kpi` | `sm`（允许 `sm`/`md`） | `declarative` / `stat-kpi` | 30 秒（聚焦刷新） |

## 4. 配置项、环境变量与密钥（Vault）

| 配置键 (`key`) | 环境变量 (`env`) | 类型 | 必填 | Vault 托管 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `headscaleUrl` | `HEADSCALE_URL` | `url` | 否 | 否 | Headscale API 内部调用地址 |
| `headscaleControlUrl` | `HEADSCALE_CONTROL_URL` | `url` | 否 | 否 | 客户端接入用的公网控制面 URL |
| `headscaleApiKey` | `HEADSCALE_API_KEY` | `string` | 否 | 是（`api_key`） | API 密钥（亦支持 `HEADSCALE_API_KEY_FILE`） |
| `headplanePublicUrl` | `HEADPLANE_PUBLIC_URL` | `url` | 否 | 否 | 可选外部 Headplane 管理面板链接 |

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`mesh`（默认关闭，兼容前缀：`mesh_`）。
- **权限策略**：查看归属 `read`，重命名归属 `write`，路由审批/删节点/签发密钥归属 `high_risk`；默认角色 `chief`、`guardian`、`operator`。
- **工具列表**：`mesh_overview`、`mesh_node_rename`、`mesh_admin`。
- **Agent 路由**：关键词「mesh」「headscale」「tailscale」「组网」「子网路由」优先引导至 `operator` / `guardian`。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：`mesh_routing_rules`（记录各节点的分流规则版本与 JSON 配置）。
- **备份路径 (`backupPaths`)**：无独立目录（随核心 SQLite 数据库一并备份）。
- **健康检查**：`GET /api/mesh/overview`（超时 `8000ms`）。
