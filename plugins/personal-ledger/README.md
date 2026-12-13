# 往来账 Personal Ledger（`personal-ledger`）

## 1. 简介与协议类型

- **插件 ID**：`personal-ledger`
- **协议类型**：`native-fullstack`
- **所属分类**：`personal`
- **默认启用**：`false`
- **功能概述**：用于记录个人人情往来、借贷结算与分组核销的轻量本地账本。强制启用独立的二级 PIN 锁、错误次数退避锁定以及空闲自动加锁机制，防止隐私数据在主会话中裸露。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `personal.ledger` | 提供受 PIN 锁保护的往来账务分类、分组结算与统计导出能力 |
| 消费 (`consumes`) | 无 | 独立个人空间模块 |
| 强依赖 (`requires`) | 无 | 按需启用，无前置依赖 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`panel-group`（分组：`personal`）
- **主视图**：`ledger`（显示名称：往来账，简称：往来账，排序：`20`）
- **路由别名**：`personal-ledger`、`accounting`、`finance`

### 首页卡片

- 出于财务隐私保护原则，本插件默认不在首页工作台展示账务明细或金额 KPI。

## 4. 配置项、环境变量与密钥（Vault）

- 无外部环境变量依赖；首次进入 `ledger` 视图时由用户设置本地二级 PIN（以加盐哈希存于 `personal_security` 表）。

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`personal_ledger`（默认关闭，兼容前缀：`personal_ledger_`）。
- **权限策略**：独立授权域 `personal_ledger`，默认授权角色 `chief`、`office`，输出上限 `10000` 字符。
- **工具列表**：
  - `personal_ledger_lock`（变更）：查看锁定状态或立即锁定当前账本会话。
  - `personal_ledger_manage`（变更）：在合法解锁窗口内执行汇总查询、分类/分组管理、记账与导出。
- **Agent 路由**：关键词「往来账」「账本」「借贷」「人情账」「ledger」优先引导至 `chief` / `office`。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：`personal_ledger_categories`、`personal_ledger_groups`、`personal_ledger_group_payments`、`personal_ledger_entries`、`personal_security`。
- **备份路径 (`backupPaths`)**：无独立目录（全部随核心 SQLite 数据库一并快照）。
- **健康检查**：`GET /api/personal/ledger/lock-status`（超时 `5000ms`）。
