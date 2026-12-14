# 个人钥匙串 Keychain（`personal-keychain`）

## 1. 简介与隔离架构

`personal-keychain` 是 Kuro Hub 的全栈自包含插件（`native-fullstack`），用于安全收纳个人的网站登录账号、服务器 SSH 凭据、API Token、软件许可与恢复码。

- **物理隔离存储**：采用 `storage.mode = 'data-root'`，独立 SQLite 数据库位于 `<DATA_DIR>/plugins/personal-keychain/personal-keychain.sqlite`，绝不污染主库。
- **独立主密钥**：AES-256-GCM 主密钥持久化于 `<DATA_DIR>/plugins/personal-keychain/.keychain.key`（32 字节随机数，`0o600` 权限），与 Agent Vault 的 `.vault.key` 完全独立。
- **独立二级密码锁**：使用 `scrypt` 盐值哈希 + 常量时间比对，连续输错 10 次触发 15 分钟防爆破锁定；未解锁时所有数据接口统一返回 `HTTP 423 (KEYCHAIN_LOCKED)`。

## 2. 防窥工作台、图标定制与核心能力

- **默认不平铺全量明细**：`/summary` 仅返回分类计数、待审核提案数、同步状态摘要和最多 6 条首页固定常用（仅含脱敏账号预览，零明文）。
- **按需检索与限时查看**：列表检索要求提供过滤条件；点击查看/复制时通过 `/items/:id/reveal` 按需解密并记录审计日志（绝不记录明文）。
- **智能品牌图标与 IconHub 联动定制**：
  - 默认 `auto` 模式自动优先按域名与标题匹配宿主 IconHub 图标库（未启用 IconHub 时优雅静默降级），并内置常见品牌彩色 SVG 兜底（GitHub、Telegram、Spotify、Cloudflare、OpenAI、DeepSeek、Gemini、Antigravity、Unraid、TMDB、阿里云、Bitwarden、Proxmox、Docker、Tailscale 等）。
  - 支持在卡片上点击图标或在新建/编辑抽屉中自由切换为 **自动匹配**、**IconHub 图标库**、**自定义图片 URL** 或 **Emoji**，且 Bitwarden 重同步不会覆盖用户的自定义图标。
- **批量导入（零明文预览）**：支持自动识别 Chrome/Edge CSV、Bitwarden JSON 与 1Password JSON；解析结果仅暂存于服务端短期内存批次（10 分钟 TTL），浏览器预览不含任何明文密码。
- **选择性无损迁移**：可从「个人笔记」和旧版「Agent Vault」按需勾选迁移至加密钥匙串，不删除原始数据。

## 3. 自托管 Bitwarden / Vaultwarden 直连同步

内置纯 Node 24 原生协议与加密客户端（零外部依赖，完整支持 **PBKDF2-SHA256** 与 **Argon2id** KDF、RFC 5869 HKDF-Expand 与 `AesCbc256_HmacSha256_B64` 验签解密）：

- **严格单向只读拉取（上游 SSOT）**：仅从自托管 Bitwarden / Vaultwarden 拉取并解密至本地独立钥匙串加密存储，绝不向上游回写或修改数据。
- **双模式认证**：
  - **API Key + 主密码（推荐，免 2FA）**：通过 `client_credentials` 获取令牌，结合主密码在服务端内存中完成保险库解密，适合开启两步验证的账号与后台定时自动同步。
  - **邮箱 + 主密码**：支持可选 6 位 TOTP 验证码；遇到 2FA 时返回清晰中文提示。
- **局域网自签名证书支持**：可按需开启「信任局域网自签名 TLS 证书」，仅作用于该次同步连接，不影响全局 TLS 校验。
- **幂等增量更新与后台定时同步**：
  - 按 `(external_source, external_id)` 幂等更新已有条目，完整保留用户本地设置的**置顶状态（`pinned` / `pin_order`）**与**自定义图标（`iconType` / `iconValue`）**。
  - 支持配置定时自动同步间隔（30 分钟 / 2 小时 / 6 小时 / 24 小时），由插件后台任务 `bitwarden-auto-sync` 在服务端加密边界内静默执行。
  - 所有 Bitwarden 凭据（主密码、Client ID、Client Secret）均以插件主密钥 AES-256-GCM 加密存储，接口绝不向前端回传明文。

## 4. 零明文 MCP 工具

插件内置 5 个 `in-process` 零明文 MCP 工具（默认授权 `chief`、`guardian` 角色）：

1. `keychain_search`：按关键词、分类或标签检索元数据，绝不返回明文。
2. `keychain_get_meta`：查看单条记录的结构存在状态与自定义字段名，绝不返回明文。
3. `keychain_propose_save`：将新增/更新建议加密写入待确认提案队列，须由用户在钥匙串页面批准后生效。
4. `keychain_broker_http`：仅在服务端内存中解密并注入鉴权头发起 HTTP 请求，内置 SSRF 拦截并彻底擦除返回体/响应头/错误中的密钥明文。
5. `keychain_request_lease`：仅限 `guardian` 角色申请最长 120 秒的一次性哈希租约句柄并写审计日志。
