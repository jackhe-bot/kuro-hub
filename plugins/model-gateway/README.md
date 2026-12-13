# 模型网关 Model Gateway（`model-gateway`）

## 1. 简介与协议类型

- **插件 ID**：`model-gateway`
- **协议类型**：`native-fullstack`
- **所属分类**：`ai`
- **默认启用**：`true`
- **功能概述**：提供统一的多厂商 LLM 接入层、场景化模型槽位（Slot）分配、连通性探针与自适应配额统计，供 `agent-chat` 及其他 AI 插件透明调用。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `llm-gateway`、`quota-hub` | 统一模型推理路由与多通道配额监控数据 |
| 消费 (`consumes`) | `secret-store` | 通过 Vault 安全托管各模型供应商的 API Key |
| 强依赖 (`requires`) | 无 | 可独立工作并支持在设置页动态增删供应商 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **默认导航区域 (`nav.zone`)**：`settings-tab`（同时在 `chat-sidebar` 注册独立用量视图）
- **设置页标签**：`settings-model-gateway`（显示名称：模型网关与槽位，排序：`20`）
- **Chat 侧栏视图**：`agent-usage`（显示名称：额度与用量，简称：用量，排序：`30`，别名：`usage` / `quota` / `model-usage`）

### 首页卡片

| 卡片 ID | 标题 | 默认启用 | 槽位 (`slot`) | 尺寸 | 渲染模式 / 模板 | 刷新周期 |
| --- | --- | --- | --- | --- | --- | --- |
| `quota-kpi` | 模型额度与健康 | `true` | `hero-kpi` | `sm`（允许 `sm`/`md`） | `declarative` / `stat-kpi` | 60 秒（点击跳转 `agent-usage`） |

## 4. 配置项、环境变量与密钥（Vault）

| 配置键 (`key`) | 环境变量 (`env`) | 类型 | 必填 | Vault 托管 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `gatewayUrl` | `MODEL_GATEWAY_URL` | `url` | 否 | 否 | 默认 OpenAI/Anthropic 兼容上游网关地址 |
| `gatewayApiKey` | `MODEL_GATEWAY_API_KEY` | `string` | 否 | 是（`api_key`） | 上游网关密钥（亦支持 `MODEL_GATEWAY_API_KEY_FILE`） |
| `deepseekApiKey` | `DEEPSEEK_API_KEY` | `string` | 否 | 是（`api_key`） | 可选直连模型密钥（亦支持 `DEEPSEEK_API_KEY_FILE`） |

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`model_gateway`（默认启用，作用域：`read`，默认授权角色：`chief`、`guardian`、`operator`、`reviewer`）。
- **工具列表**：
  - `list_providers`（只读）：查看所有已配置供应商及连通性状态。
  - `list_models`（只读）：查看启用模型与槽位绑定。
  - `get_quotas`（只读）：获取模型配额、Token 消耗及限流状态。
- **Agent 路由**：关键词匹配「模型」「配额」「quota」「token」「用量」时优先路由至 `chief` / `operator`。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：配置持久化于 `settings` 表的模型网关命名空间键，用量事件关联 `audit_logs` 与会话记录。
- **备份路径 (`backupPaths`)**：无独立文件目录（随核心 SQLite 数据库一并备份）。
- **健康检查**：`GET /api/model-gateway/providers`（超时 `8000ms`）。
