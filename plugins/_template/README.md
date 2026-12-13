# 示例插件（Plugin Manifest V2 标准文档模板）

> 本目录是 Kuro Hub 插件开发的标准脚手架。所有内置插件与扩展插件的 `README.md` 均遵循以下 **6 节固定结构**，便于开发者、运维人员与 AI Agent 快速检索能力边界。

## 1. 简介与协议类型

- **插件 ID**：`example-plugin`
- **协议类型**：`http-service`（另支持 `native-fullstack` / `iframe-embed` / `mcp-only` / `declarative-card`）
- **所属分类**：`custom`
- **默认启用**：`false`
- **定位说明**：演示 Kuro Hub Plugin Manifest V2 的全部标准字段，包括能力图谱、导航视图、首页工作台卡片、MCP 工具桥接、Agent 主动巡检与配置项校验。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `example.service` | 向平台与其他插件暴露示例业务能力 |
| 消费 (`consumes`) | `secret-store` | 可选消费 Vault 密钥库以安全托管 API 令牌 |
| 强依赖 (`requires`) | 无 | 独立运行，不强依赖其他插件 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`panel-group`（分组：`workspace`）
- **主视图**：`example-plugin`（显示名称：示例插件，简称：示例，排序权重：`90`）
- **路由别名**：`example`、`sample-plugin`
- **渲染模式**：受控 `iframe`（读取配置项 `baseUrl`）

### 首页卡片

| 卡片 ID | 标题 | 默认启用 | 槽位 (`slot`) | 尺寸 | 渲染模式 / 模板 | 刷新周期 |
| --- | --- | --- | --- | --- | --- | --- |
| `example-kpi` | 示例服务状态 | `false` | `hero-kpi` | `sm`（允许 `sm`/`md`） | `declarative` / `stat-kpi` | 30 秒（聚焦刷新） |

## 4. 配置项、环境变量与密钥（Vault）

| 配置键 (`key`) | 环境变量 (`env`) | 类型 | 必填 | Vault 托管 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `baseUrl` | `EXAMPLE_PLUGIN_URL` | `url` | 是 | 否 | 上游 HTTP 服务地址 |
| `apiToken` | `EXAMPLE_PLUGIN_TOKEN` | `string` | 是 | 是（`api_key`） | Bearer 鉴权令牌，推荐使用 Vault 引用 |
| `pollIntervalSec` | `EXAMPLE_PLUGIN_POLL_SEC` | `number` | 否 | 否 | 主动巡检周期（秒），默认 `300` |

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 模式**：`http-action-bridge`（默认关闭，命名空间：`example`）
- **权限策略**：作用域 `example_service`，默认授权角色 `chief`、`operator`，输出截断上限 `8000` 字符。
- **工具列表**：
  - `example_status`（只读）：通过 `GET /api/status` 获取健康状态与关键指标。
- **Agent 主动接入**：
  - 主动巡检源 `example-monitor`（每 5 分钟拉取 `/api/plugins/example-plugin/events`，按 `eventId` 去重）。
  - 收件箱快捷动作：`acknowledge`（标记已阅，直接执行）、`trigger_remediation`（执行修复，需人工二次确认）。
  - 路由提示：优先分派给 `chief`、`operator` 角色。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：无独立内置表（由外部服务自行持久化；如需本地缓存可写入 `settings` 命名空间）。
- **备份路径 (`backupPaths`)**：无（`[]`）。
- **健康检查**：`GET /api/plugins/example-plugin/health`（超时 `5000ms`）。
