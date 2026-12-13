# 快照与备份 Backup（`backup`）

## 1. 简介与协议类型

- **插件 ID**：`backup`
- **协议类型**：`native-fullstack`
- **所属分类**：`ops`
- **默认启用**：`true`
- **功能概述**：基于纯 Node.js POSIX USTAR/PAX Tar 与 `KUROBAK1` 容器格式实现的零外部命令依赖备份引擎。自动打包核心 SQLite 数据库与各插件声明的 `backupPaths`，支持定时自动快照、保留份数滚动清理、上传归档预览校验以及恢复前自动生成 `pre_restore` 保护快照。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `snapshot-backup` | 提供全站快照创建、定时归档、安全校验与原子恢复能力 |
| 消费 (`consumes`) | 无 | 自动汇聚所有已注册插件的 `backupPaths` 声明 |
| 强依赖 (`requires`) | 无 | 核心默认启用运维模块 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`settings-tab`
- **设置页标签**：`settings-backup`（显示名称：备份与快照，简称：备份，排序：`30`）
- **路由别名**：`backup`、`snapshots`、`restore`

### 首页卡片

- 本插件默认不注册首页卡片，所有快照管理与恢复操作集中在「系统设置 → 备份与快照」标签页执行。

## 4. 配置项、环境变量与密钥（Vault）

| 配置键 (`key`) | 环境变量 (`env`) | 类型 | 必填 | Vault 托管 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `dataDir` | `DATA_DIR` | `string` | 否 | 否 | 核心数据与快照存储基准目录（默认 `./data`） |

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`backup`（默认启用，兼容前缀：`backup_`）。
- **权限策略**：查看快照归属 `read`，手工创建快照归属 `write`，修改自动计划归属 `high_risk`；默认角色 `chief`、`guardian`、`operator`。整站恢复出于安全红线仅允许管理员在 Web UI 经预览确认后执行。
- **工具列表**：`backup_status`、`backup_create`、`backup_schedule_update`。
- **Agent 路由**：关键词「备份」「快照」「恢复」「backup」「snapshot」「灾备」优先引导至 `operator` / `guardian`。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：定时策略保存于 `settings` 表的 `hub_backup_schedule` 键，快照元数据索引保存在 `hub-snapshots/index.json`。
- **备份路径 (`backupPaths`)**：`['hub-snapshots/']`（快照归档存储目录；创建新快照时自动跳过自身以防递归打包）。
- **健康检查**：`GET /api/backup/status`（超时 `5000ms`）。
