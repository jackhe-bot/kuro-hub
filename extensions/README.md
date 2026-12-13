# Kuro Hub 扩展挂载目录（`extensions/`）

`extensions/` 用于挂载**私有扩展、自研业务插件与第三方集成插件**。本目录已通过 `.gitignore` 默认忽略除 `README.md` 和 `.gitignore` 之外的全部文件，因此你可以放心地将包含内部系统集成、私有审批流、邮件/工单/智能家居桥接逻辑的插件挂载到 `/app/extensions/<plugin-id>/`，无需担心泄露到公开 Git 仓库。

## 1. 支持的 5 种插件协议

Kuro Hub 插件清单（Manifest V2）支持以下五种接入协议，按集成深度由浅入深排列：

| 协议类型 (`protocol`) | 典型场景 | 是否需要独立容器 / 进程 | 前端渲染方式 | Agent / MCP 接入 |
| --- | --- | --- | --- | --- |
| `declarative-card` | 状态卡片、KPI 仪表、快捷链接集合 | 否（纯清单声明） | 内置卡片模板渲染 | 可选（只读数据源） |
| `iframe-embed` | 嵌入 Grafana、Portainer、HomeAssistant、内部后台 | 由目标服务自行托管 | 受控安全 `iframe` 视图 | 可选（外部 MCP / 动作桥） |
| `mcp-only` | 纯 AI 工具源（无独立 Web 页面，如内部检索、工单库、邮件箱） | 可选（STDIO / Streamable HTTP） | 仅在插件中心与角色权限矩阵中展示 | 直接向 MCP Hub 暴露工具与主动巡检 |
| `http-service` | 语言无关的微服务插件（Python / Go / Node / Rust），含 HTTP Action Bridge | 独立 Sidecar / 外部 HTTP 服务 | 卡片模板、`iframe` 或代理页面 | 通过 `http-action-bridge` 暴露 MCP 工具、收件箱动作与主动巡检源 |
| `native-fullstack` | 与 Kuro Hub 同进程运行的原生全栈插件（官方内置插件均采用此模式） | 否（同进程挂载路由与视图） | 原生前端视图模块 + 原生首页组件 | 完整后端能力、MCP 工具与客户端动作 |

## 2. 目录结构规范

每个扩展以独立的 `<plugin-id>` 目录存在，最低只需一个合法的 `manifest.mjs`（推荐附带 `README.md`）：

```text
extensions/
├── .gitignore
├── README.md
└── my-ticket-bridge/
    ├── manifest.mjs        # 必需：Manifest V2 声明（export default { ... }）
    ├── README.md           # 推荐：按 6 节标准说明用途、配置与工具
    └── assets/             # 可选：自定义图标或静态模板
```

- 插件目录名必须与 `manifest.mjs` 中的 `id` 保持一致，仅允许小写字母、数字和短横线（`/^[a-z0-9][a-z0-9-]{0,63}$/`）。
- 与内置插件同 ID 时，核心加载器默认以内置插件为基准并拒绝未声明覆写权限的冲突插件；私有扩展建议使用带命名空间前缀的 ID（如 `corp-mail`、`lab-hass`、`team-gitlab`）。

## 3. 通过 `compose.override.yaml` 挂载私有插件

在部署目录新建（或编辑）`compose.override.yaml`，将宿主机私有扩展目录以只读方式挂载到容器的 `/app/extensions/`：

```yaml
services:
  homenet-hub:
    volumes:
      # 挂载单个私有扩展目录（推荐只读挂载）
      - ./my-extensions/team-mail-bridge:/app/extensions/team-mail-bridge:ro
      # 或挂载整个自定义扩展集合目录
      # - ./my-extensions:/app/extensions:ro
    environment:
      # 如需自定义扫描路径（默认 /app/extensions）
      KURO_EXTENSIONS_DIR: /app/extensions
```

如果你的插件属于 `http-service`（例如一个独立的 Python FastAPI / Go 微服务），可以在同一份 `compose.override.yaml` 中并行编排 Sidecar 容器，并通过内部 Docker 网络互通：

```yaml
services:
  my-ticket-service:
    image: ghcr.io/example/my-ticket-bridge:latest
    restart: unless-stopped
    environment:
      PORT: "9100"
      SERVICE_TOKEN: "${TICKET_BRIDGE_TOKEN}"
    networks:
      - default

  homenet-hub:
    volumes:
      - ./my-extensions/my-ticket-bridge:/app/extensions/my-ticket-bridge:ro
    depends_on:
      - my-ticket-service
```

随后重启服务即可被自动发现：

```bash
docker compose up -d
```

## 4. 快速起步：复用官方模板

- **通用插件脚手架**：复制 [`../plugins/_template/`](../plugins/_template/) 到 `extensions/<your-plugin-id>/`，按需删减不需要的区块。
- **Agent 主动交互插件样板**：复制 [`../plugins/_template-agent-source/`](../plugins/_template-agent-source/)，它完整演示了如何基于 `http-action-bridge`、`agent.proactiveSource`、`agent.inboxActions` 与 `redlines` 接入私有邮件、GitLab、工单或智能家居通知。
- **Web UI 免代码接入**：对于纯声明式的 `http-service` / `iframe-embed` / `mcp-only` / `declarative-card` 扩展，也可以直接在 Kuro Hub 后台的「插件中心」粘贴 JSON 清单导入，无需触碰宿主机文件系统。

## 5. 安全与密钥管理原则

1. **严禁硬编码密钥**：任何 API Key、OAuth Token、Webhook Secret 或 Basic Auth 密码都必须在 `configSchema` 中标记 `secret: true`，并通过 Vault 密钥引用（例如 `vault://my-plugin/api_token`）或 `*_FILE` 密钥文件注入。
2. **最小权限与红线声明**：为 MCP 工具配置准确的 `policy.scopeKey`、`defaultRoles` 与只读/写/高危分级；涉及外发、删改或资金/生产变更的动作必须在 `redlines` 中标记需要人工二次确认。
3. **验证清单语法**：每次修改 `manifest.mjs` 后，在宿主机或容器中运行：

```bash
node --check extensions/<your-plugin-id>/manifest.mjs
```
