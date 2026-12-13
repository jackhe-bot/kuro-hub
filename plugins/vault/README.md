# 密钥保险库 Vault（`vault`）

## 1. 简介与协议类型

- **插件 ID**：`vault`
- **协议类型**：`native-fullstack`
- **所属分类**：`security`
- **默认启用**：`true`
- **功能概述**：为 Kuro Hub 全平台与 AI Agent 提供基于 AES-256-GCM 的静态加密密钥存储、动态脱敏注入、短期租约签发（Secret Lease）及零明文出站代理（Secret Broker），确保敏感 API Key、密码与 Token 不落入明文配置或模型上下文。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `secret-store`、`secret-lease`、`secret-broker` | 加密凭据存储、短期受限租约签发与凭据代注出站代理 |
| 消费 (`consumes`) | 无 | 安全底座插件，无上游能力依赖 |
| 强依赖 (`requires`) | 无 | 核心默认启用模块 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`chat-sidebar`
- **主视图**：`agent-vault`（显示名称：密钥保险库，简称：Vault，排序：`40`）
- **路由别名**：`secret-vault`、`secrets`、`vault`
- **角标提示**：展示待处理的密钥录入申请数量（`/api/vault/requests?status=pending`）

### 首页卡片

- 本插件默认不注册首页卡片，所有密钥管理与审计均在 `agent-vault` 独立视图中集中完成。

## 4. 配置项、环境变量与密钥（Vault）

| 配置键 (`key`) | 环境变量 (`env`) | 类型 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `masterKey` | `VAULT_MASTER_KEY` | `string`（密钥） | 否 | 64 位 Hex 或 32 字节 Base64 主密钥；未配置时自动在 `DATA_DIR/.vault.key` 生成 |
| `masterKeyFile` | `VAULT_MASTER_KEY_FILE` | `string` | 否 | Docker Secret 或宿主机只读密钥文件路径 |

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`vault`（兼容前缀：`vault_`）
- **权限策略**：作用域 `vault_lease`，默认仅授予 `guardian`（安全守卫）角色，输出截断上限 `6000` 字符。
- **工具列表**：
  - `vault_list`（兼容 `vault_list_keys`，只读）：列举密钥元数据与脱敏预览，绝不泄露明文。
  - `vault_request`（兼容 `vault_request_secret`，变更）：发起密钥录入请求，触发收件箱/侧栏审批。
  - `vault_lease_issue`（兼容 `vault_issue_lease`，极高敏 `vault_lease`）：签发带 TTL 与用途审计的短期租约。
  - `vault_http_request`（变更）：通过 Secret Broker 代为注入凭据并转发受控 HTTP 请求。
- **Agent 协同**：收件箱内置 `fulfill_secret_request` 动作，支持一键跳转到 `agent-vault` 完成凭据录入。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：`vault_secrets`、`vault_audit_logs`、`vault_secret_requests`。
- **备份路径 (`backupPaths`)**：`['.vault.key']`（整库快照时须配合主密钥或导出加密口令妥善保管）。
- **健康检查**：`GET /api/vault/secrets`（超时 `5000ms`，需要管理员会话）。
