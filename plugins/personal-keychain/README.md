# 个人钥匙串 Keychain（`personal-keychain`）

## 1. 简介与隔离架构

`personal-keychain` 是 Kuro Hub 的全栈自包含插件（`native-fullstack`），用于安全收纳个人的网站登录账号、服务器 SSH 凭据、API Token、软件许可与恢复码。

- **物理隔离存储**：采用 `storage.mode = 'data-root'`，独立 SQLite 数据库位于 `<DATA_DIR>/plugins/personal-keychain/personal-keychain.sqlite`，绝不污染主库。
- **独立主密钥**：AES-256-GCM 主密钥持久化于 `<DATA_DIR>/plugins/personal-keychain/.keychain.key`（32 字节随机数，`0o600` 权限），与 Agent Vault 的 `.vault.key` 完全独立。
- **独立二级密码锁**：使用 `scrypt` 盐值哈希 + 常量时间比对，连续输错 10 次触发 15 分钟防爆破锁定；未解锁时所有数据接口统一返回 `HTTP 423 (KEYCHAIN_LOCKED)`。

## 2. 防窥工作台与核心能力

- **默认不平铺全量明细**：`/summary` 仅返回分类计数、待审核提案数和最多 6 条首页固定常用（仅含脱敏账号预览，零明文）。
- **按需检索与限时查看**：列表检索要求提供过滤条件；点击查看/复制时通过 `/items/:id/reveal` 按需解密并记录审计日志（绝不记录明文）。
- **批量导入（零明文预览）**：支持自动识别 Chrome/Edge CSV、Bitwarden JSON 与 1Password JSON；解析结果仅暂存于服务端短期内存批次（10 分钟 TTL），浏览器预览不含任何明文密码。
- **选择性无损迁移**：可从「个人笔记」和旧版「Agent Vault」按需勾选迁移至加密钥匙串，不删除原始数据。

## 3. 零明文 MCP 工具

插件内置 5 个 `in-process` 零明文 MCP 工具（默认授权 `chief`、`guardian` 角色）：

1. `keychain_search`：按关键词、分类或标签检索元数据，绝不返回明文。
2. `keychain_get_meta`：查看单条记录的结构存在状态与自定义字段名，绝不返回明文。
3. `keychain_propose_save`：将新增/更新建议加密写入待确认提案队列，须由用户在钥匙串页面批准后生效。
4. `keychain_broker_http`：仅在服务端内存中解密并注入鉴权头发起 HTTP 请求，内置 SSRF 拦截并彻底擦除返回体/响应头/错误中的密钥明文。
5. `keychain_request_lease`：仅限 `guardian` 角色申请最长 120 秒的一次性哈希租约句柄并写审计日志。
