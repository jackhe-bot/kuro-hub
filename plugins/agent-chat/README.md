# AI 协同工作台 Agent Chat（`agent-chat`）

## 1. 简介与协议类型

- **插件 ID**：`agent-chat`
- **协议类型**：`native-fullstack`
- **所属分类**：`ai`
- **默认启用**：`true`
- **功能概述**：Kuro Hub 的核心智能体运行时宿主，提供多角色协作频道、统一主动收件箱、Cron 定时任务引擎、产物归档中心以及角色记忆/技能配置界面。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `agent-runtime`、`inbox-host`、`schedule-engine` | 支撑多角色对话执行、统一收件箱聚合与周期任务调度 |
| 消费 (`consumes`) | `llm-gateway`、`mcp-hub` | 消费模型网关推理通道与 MCP Hub 工具总线 |
| 强依赖 (`requires`) | 无 | 可在未配置外部模型前进入设置与只读浏览状态 |

## 3. Tab 导航与首页卡片默认布局

### 导航项（全部注册于 `chat-sidebar`）

| 视图 ID (`viewId`) | 显示名称 | 简称 | 排序 | 路由别名 | 角标来源 |
| --- | --- | --- | --- | --- | --- |
| `agent-chat` | 协同频道 | 频道 | `10` | `chat`、`channels`、`rooms` | `/api/agent-chat/bootstrap` |
| `agent-inbox` | 统一收件箱 | 收件箱 | `15` | `inbox`、`digest`、`agent-digest` | `/api/inbox/feed?unreadOnly=true` |
| `agent-schedules` | 定时任务 | 定时 | `20` | `schedules`、`cron` | `/api/agent-chat/schedules/results?unreadOnly=true` |
| `agent-artifacts` | 产物管理 | 产物 | `25` | `artifacts`、`files` | 无 |
| `agent-settings` | 智能体设置 | 角色设置 | `50` | `roles`、`agent-config` | 无 |

### 首页卡片

- 本插件主要承载 Chat 空间主工作流，默认不占用 Work 首页槽位。

## 4. 配置项、环境变量与密钥（Vault）

| 配置键 (`key`) | 环境变量 (`env`) | 类型 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `agentArtifactsRoot` | `AGENT_ARTIFACTS_ROOT` | `string` | 否 | Agent 产物文件的持久化存储根目录 |
| `agentArtifactsDisplayPath` | `AGENT_ARTIFACTS_DISPLAY_PATH` | `string` | 否 | 界面中展示的逻辑目录提示 |
| `enableScheduler` | `ENABLE_SCHEDULER` | `boolean` | 否 | 是否启用内置定时调度器（默认 `true`） |
| `timezone` | `TZ` | `string` | 否 | Cron 表达式与每日简报使用的时区（默认 `UTC`） |

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`chat`（兼容前缀：`chat_`、`schedule_`、`schedules_`、`hub_subagent_`、`hub_session_`、`skill_`）。
- **权限策略**：默认作用域 `write`，默认角色 `chief`、`guardian`、`operator`，输出上限 `16000` 字符。
- **核心工具**：`chat_status`、`chat_dispatch`、`schedules_list`、`schedule_manage`、`hub_subagent_spawn_or_reuse`、`hub_session_list`、`skill_list`。
- **主动巡检与收件箱**：内置 `assistant-open-loops` 巡检源（每 5 分钟同步待办闭环与简报），支持在收件箱一键打开频道、派生新会话或标记已解决，并按关键词在全角色矩阵中进行语义路由。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：`agent_chat_config`、`agent_chat_role_prefs`、`agent_chat_rooms`、`agent_chat_messages`、`agent_chat_artifacts`、`agent_chat_artifacts_v2`、`agent_chat_role_contexts`、`agent_chat_todos`、`agent_chat_storage_targets`、`agent_chat_skills`、`agent_chat_schedules`、`assistant_concerns`、`assistant_memories`、`assistant_role_memory_profiles`、`assistant_open_loops`、`assistant_events`、`assistant_briefings`、`assistant_proposals`、`assistant_notification_state`、`inbox_item_threads`、`inbox_item_state`。
- **备份路径 (`backupPaths`)**：数据库表随核心快照备份；大体积产物目录可通过 `AGENT_ARTIFACTS_ROOT` 单独挂载管理。
- **健康检查**：`GET /api/agent-chat/bootstrap`（超时 `8000ms`）。
