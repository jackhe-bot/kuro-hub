# 日志中心 Logs（`logs`）

## 1. 简介与协议类型

- **插件 ID**：`logs`
- **协议类型**：`native-fullstack`
- **所属分类**：`observability`
- **默认启用**：`true`
- **功能概述**：提供全平台统一可观测日志中心，在一个界面中聚合安全事件与反代报错、后台任务执行日志、MCP 工具/密钥调用审计以及操作留痕，支持按严重级别筛选、置顶关键条目与清理前预览。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `log-aggregator` | 为全平台插件提供统一日志检索、置顶标记与过期裁剪能力 |
| 消费 (`consumes`) | 无 | 底层可观测性插件，兼容其他插件未启用的降级场景 |
| 强依赖 (`requires`) | 无 | 核心默认启用模块 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`panel-bottom`
- **主视图**：`logs`（显示名称：日志中心，简称：日志，排序：`10`）
- **路由别名**：`audit`、`security-logs`、`events`
- **角标提示**：展示未处理安全告警与异常条目计数（`/api/logs/overview`）

### 首页卡片

| 卡片 ID | 标题 | 默认启用 | 槽位 (`slot`) | 尺寸 | 渲染模式 / 模板 | 刷新周期 |
| --- | --- | --- | --- | --- | --- | --- |
| `logs-kpi` | 异常与审计动态 | `true` | `hero-kpi` | `sm`（允许 `sm`/`md`） | `declarative` / `stat-kpi` | 30 秒（聚焦刷新） |

## 4. 配置项、环境变量与密钥（Vault）

- 本插件无需额外环境变量配置，保留期与清理策略可直接在界面触发预览与执行。

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`logs`（默认启用，兼容前缀：`logs_`、`audit_`）。
- **权限策略**：查询工具归属 `read`，置顶操作归属 `write`，批量清理归属 `high_risk`；默认角色 `chief`、`guardian`、`operator`、`reviewer`。
- **工具列表**：`logs_query`、`audits_list`、`logs_pin`、`logs_cleanup`。
- **Agent 路由**：关键词「日志」「审计」「报错」「logs」「audit」「安全事件」优先引导至 `guardian` / `operator` / `reviewer`。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：`audit_logs`、`security_events`、`security_event_clear_marks`、`agent_mcp_call_logs`、`vault_audit_logs`。
- **备份路径 (`backupPaths`)**：无独立文件目录（全部持久化于 SQLite 主库）。
- **健康检查**：`GET /api/logs/overview`（超时 `5000ms`）。
