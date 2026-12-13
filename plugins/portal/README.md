# 门户导航 Portal（`portal`）

## 1. 简介与协议类型

- **插件 ID**：`portal`
- **协议类型**：`native-fullstack`
- **所属分类**：`workspace`
- **默认启用**：`true`
- **功能概述**：提供类似 Homepage 的可视化门户分组与快捷服务卡片管理，支持与 `iconhub` 联动绑定图标，以及从反向代理规则一键导入服务入口。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `portal-nav` | 向首页工作台与全局搜索提供结构化服务导航目录 |
| 消费 (`consumes`) | `icon-provider` | 可选消费 `iconhub` 提供的自托管图标直链 |
| 强依赖 (`requires`) | 无 | 未启用图标库时自动降级为内置矢量图标或首字母徽章 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`panel-group`（分组：`workspace`）
- **主视图**：`homepage`（显示名称：Homepage 管理，简称：门户，排序：`10`）
- **路由别名**：`portal`、`bookmarks`、`links`

### 首页卡片

| 卡片 ID | 标题 | 默认启用 | 槽位 (`slot`) | 尺寸 | 渲染模式 / 模板 | 刷新周期 |
| --- | --- | --- | --- | --- | --- | --- |
| `portal-quick-links` | 常用服务入口 | `true` | `main-left` | `lg`（允许 `md`/`lg`/`full`） | `declarative` / `quick-links` | 120 秒（聚焦刷新） |

## 4. 配置项、环境变量与密钥（Vault）

| 配置键 (`key`) | 环境变量 (`env`) | 类型 | 必填 | Vault 托管 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `baseUrl` | `BASE_URL` | `url` | 否 | 否 | 站点外部基准 URL，用于规范化相对链接与分享地址 |

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`portal`（兼容前缀：`portal_`）。
- **权限策略**：写操作归属 `write` 作用域，默认授权角色 `chief`、`operator`，输出上限 `12000` 字符。
- **工具列表**：
  - `portal_get`（只读）：获取完整门户配置、分组列表与修订版本号。
  - `portal_upsert_item`（变更）：单卡增量新增或修改门户条目。
- **Agent 路由**：关键词「门户」「导航」「homepage」「portal」「快捷入口」优先引导至 `chief` / `operator`。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：`portal_config`（带乐观锁 `revision` 修订控制）。
- **备份路径 (`backupPaths`)**：无独立目录（随 SQLite 主库备份）。
- **健康检查**：`GET /api/portal/status`（超时 `5000ms`）。
