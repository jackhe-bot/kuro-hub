# 通用事件源桥接（Agent 主动交互插件参考样板）

> 本样板面向需要自定义接入外部通知源（如企业邮箱、工单系统、代码托管 MR/PR、运维告警或 Webhook 聚合服务）的开发者。复制至 `extensions/<your-id>/` 并修改接口映射后，即可让 Kuro Hub 的主助理与协作角色具备主动巡检、收件箱研判、草稿生成与受控审批能力。

## 1. 简介与协议类型

- **插件 ID**：`template-agent-source`
- **协议类型**：`http-service`
- **所属分类**：`ai`
- **默认启用**：`false`
- **定位说明**：基于 `http-action-bridge` 的零侵入 Agent 主动接入样板，完整展示 `proactiveSource`（主动巡检源）、`inboxActions`（收件箱交互按钮）与 `redlines`（不可越权安全红线）的声明规范。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `agent.proactive-source`、`external.inbox-bridge` | 向主动助理与收件箱提供结构化外部事件流与审批动作 |
| 消费 (`consumes`) | `secret-store`、`inbox-host`、`agent-runtime` | 使用 Vault 托管令牌，向收件箱投递卡片并分派协作角色 |
| 强依赖 (`requires`) | `inbox-host` | 需要 `agent-chat` 插件提供收件箱宿主能力 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`hidden`（不占用独立一级 Tab，事件统一汇聚至 `agent-inbox` 统一收件箱）。

### 首页卡片

| 卡片 ID | 标题 | 默认启用 | 槽位 (`slot`) | 尺寸 | 渲染模式 / 模板 | 刷新周期 |
| --- | --- | --- | --- | --- | --- | --- |
| `template-agent-source-queue` | 外部待办事件 | `false` | `main-right` | `md`（允许 `sm`/`md`） | `declarative` / `event-list` | 60 秒（点击跳转 `agent-inbox`） |

## 4. 配置项、环境变量与密钥（Vault）

| 配置键 (`key`) | 环境变量 (`env`) | 类型 | 必填 | Vault 托管 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `bridgeBaseUrl` | `AGENT_SOURCE_BRIDGE_URL` | `url` | 是 | 否 | 上游桥接服务地址（支持容器内网地址） |
| `bridgeApiToken` | `AGENT_SOURCE_BRIDGE_TOKEN` | `string` | 是 | 是（`token`） | 上游 API 的 Bearer 鉴权令牌 |
| `webhookSecret` | `AGENT_SOURCE_WEBHOOK_SECRET` | `string` | 否 | 是（`token`） | 推送模式下用于校验 HMAC 签名 |
| `pollIntervalSec` | `AGENT_SOURCE_POLL_SEC` | `number` | 否 | 否 | 主动巡检拉取间隔，默认 `180` 秒 |

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 模式**：`http-action-bridge`（命名空间：`agent_source`，作用域：`external_agent_source`，默认角色：`chief`、`office`）。
- **工具列表**：
  - `agent_source_list_events`（只读）：拉取未处理事件列表（`GET /v1/events`）。
  - `agent_source_get_detail`（只读）：查看事件正文与完整线程（`GET /v1/events/{{eventId}}`）。
  - `agent_source_create_draft`（变更）：保存回复草稿但不外发（`POST /v1/events/{{eventId}}/drafts`）。
  - `agent_source_send_reply`（高危 + 人工确认）：正式对外发送回复（`POST /v1/events/{{eventId}}/send`）。
- **主动巡检与红线 (`redlines`)**：
  - 每 3 分钟轮询未读事件，自动折叠订阅简报/营销类低优通知。
  - 收件箱卡片内置 4 个动作：「让助理起草回复」「确认并发送回复」「2 小时后提醒」「折叠此类通知」。
  - 声明 3 条硬性红线：`no-auto-external-send`（禁止未经审批外发）、`no-secret-echo`（禁止泄露凭据）、`no-bulk-close`（禁止批量关闭高优事件）。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：复用 `agent-chat` 的 `assistant_events`、`inbox_item_state` 与 `assistant_proposals`，不新增独立数据表。
- **备份路径 (`backupPaths`)**：无（`[]`）。
- **健康检查**：`GET /api/plugins/template-agent-source/health`（超时 `5000ms`）。
