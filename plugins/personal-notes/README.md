# 随手记 Personal Notes（`personal-notes`）

## 1. 简介与协议类型

- **插件 ID**：`personal-notes`
- **协议类型**：`native-fullstack`
- **所属分类**：`personal`
- **默认启用**：`true`
- **功能概述**：面向个人日常灵感、会议摘录与碎片知识的本地 Markdown 笔记空间，支持标签筛选、置顶、日历/时间线浏览、本地图片与文件附件上传以及批量 Markdown 导出。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `personal.notes` | 提供个人笔记读写、全文检索与附件存储能力 |
| 消费 (`consumes`) | 无 | 独立个人空间模块 |
| 强依赖 (`requires`) | 无 | 无前置插件依赖 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`panel-group`（分组：`personal`）
- **主视图**：`notes`（显示名称：随手记，简称：随手记，排序：`10`）
- **路由别名**：`personal-notes`、`memo`、`notebook`

### 首页卡片

| 卡片 ID | 标题 | 默认启用 | 槽位 (`slot`) | 尺寸 | 渲染模式 / 模板 | 刷新周期 |
| --- | --- | --- | --- | --- | --- | --- |
| `quick-notes` | 随手记速写 | `true` | `main-right` | `md`（允许 `sm`/`md`/`lg`） | `native-widget` | 60 秒（支持首页快速记录） |

## 4. 配置项、环境变量与密钥（Vault）

- 本插件零额外配置即可开箱使用，所有数据直接持久化于核心 `DATA_DIR` 下。

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`personal_notes`（兼容前缀：`personal_notes_`）。
- **权限策略**：独立授权域 `personal_notes`，默认仅授予 `chief` 与 `office` 角色，输出上限 `14000` 字符。
- **工具列表**：
  - `personal_notes_manage`（变更）：支持列表检索、新建、编辑、置顶、归档与导出 Markdown。
- **Agent 协同**：向收件箱注册 `save_to_notes` 快捷动作，可将重要简报或邮件摘要一键摘录为笔记。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：`personal_notes`、`personal_attachments`。
- **备份路径 (`backupPaths`)**：`['personal-attachments/']`（保存粘贴与上传的本地附件，随快照完整备份）。
- **健康检查**：`GET /api/personal/notes?limit=1`（超时 `5000ms`）。
