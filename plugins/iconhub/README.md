# IconHub 图标库（`iconhub`）

## 1. 简介与协议类型

- **插件 ID**：`iconhub`
- **协议类型**：`native-fullstack`
- **所属分类**：`workspace`
- **默认启用**：`true`
- **功能概述**：内置自托管图标库，提供 SVG/PNG/WebP 图标上传、URL 抓取、分类检索及 `/i/:slug` 持久化静态直链分发，消除外链图标失效或断网裂图问题。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `icon-provider` | 为 `portal` 与其他插件视图/卡片提供本地图标选择器与直链解析 |
| 消费 (`consumes`) | 无 | 独立资产管理模块 |
| 强依赖 (`requires`) | 无 | 无前置插件依赖 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`panel-group`（分组：`workspace`）
- **主视图**：`iconhub`（显示名称：IconHub 图标库，简称：图标库，排序：`20`）
- **路由别名**：`icons`、`icon-library`

### 首页卡片

- 本插件默认不注册首页卡片，图标通过门户快捷入口及嵌入式图标选择器直接消费。

## 4. 配置项、环境变量与密钥（Vault）

| 配置键 (`key`) | 环境变量 (`env`) | 类型 | 必填 | Vault 托管 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `engineUrl` | `ICONHUB_ENGINE_URL` | `url` | 否 | 否 | 可选外部图标搜索/优化引擎地址 |
| `engineToken` | `ICONHUB_ENGINE_TOKEN` | `string` | 否 | 是（`token`） | 图标引擎访问令牌（亦支持 `ICONHUB_ENGINE_TOKEN_FILE`） |

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`iconhub`（兼容前缀：`iconhub_`）。
- **权限策略**：归属 `read` 作用域，默认角色 `chief`、`operator`、`creator`，输出上限 `8000` 字符。
- **工具列表**：
  - `iconhub_list`（只读）：列举与检索已入库的图标 slug 与访问路径。
- **Agent 路由**：关键词「图标」「icon」「iconhub」「logo」优先分派给 `chief` / `creator`。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：`iconhub_icons`。
- **备份路径 (`backupPaths`)**：`['iconhub-icons/']`（位于 `DATA_DIR/iconhub-icons/`，由备份管理器自动打入快照）。
- **健康检查**：`GET /api/iconhub/status`（超时 `5000ms`）。
