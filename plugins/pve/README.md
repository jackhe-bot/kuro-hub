# 虚拟机 PVE（`pve`）

## 1. 简介与协议类型

- **插件 ID**：`pve`
- **协议类型**：`native-fullstack`
- **所属分类**：`infra`
- **默认启用**：`false`
- **功能概述**：对接单台或多台 Proxmox VE 宿主机，提供宿主机与 VM/LXC 实时资源遥测、电源控制、快照与备份计划、存储池巡检，以及零插件浏览器内嵌 VNC / 终端控制台。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `pve.cluster`、`pve.console` | 虚拟化集群管理 API 与交互式 VNC/Terminal 控制台 |
| 消费 (`consumes`) | `secret-store` | 通过 Vault 托管各 PVE 主机的 API Token |
| 强依赖 (`requires`) | 无 | 按需启用 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`panel-group`（分组：`infra`）
- **主视图**：`pve`（显示名称：虚拟机 PVE，简称：PVE，排序：`10`）
- **路由别名**：`proxmox`、`vms`、`pve-usage`

### 首页卡片

| 卡片 ID | 标题 | 默认启用 | 槽位 (`slot`) | 尺寸 | 渲染模式 / 模板 | 刷新周期 |
| --- | --- | --- | --- | --- | --- | --- |
| `pve-kpi` | PVE 集群概览 | `true` | `hero-kpi` | `sm`（允许 `sm`/`md`） | `declarative` / `stat-kpi` | 15 秒 |
| `pve-live-grid` | PVE 虚拟机实时监控 | `true` | `full-bottom` | `full`（允许 `lg`/`full`） | `native-widget` | 8 秒（8000ms） |

## 4. 配置项、环境变量与密钥（Vault）

| 配置键 (`key`) | 环境变量 (`env`) | 类型 | 必填 | Vault 托管 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `pveUrl` | `PVE_URL` | `url` | 否 | 否 | 默认 Proxmox VE API 地址 |
| `pveApiToken` | `PVE_API_TOKEN` | `string` | 否 | 是（`token`） | API 令牌（亦支持 `PVE_API_TOKEN_FILE` 或数据库多主机配置） |
| `pveTlsInsecure` | `PVE_TLS_INSECURE` | `boolean` | 否 | 否 | 是否跳过自签名 HTTPS 证书校验 |
| `pvePublicUrl` | `PVE_PUBLIC_URL` | `url` | 否 | 否 | 外部控制台跳转地址 |
| `protectedVmids` | `PVE_PROTECTED_VMIDS` | `string` | 否 | 否 | 逗号分隔的受保护 VMID 列表，拦截高危电源操作 |

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`pve`（默认关闭，兼容前缀：`pve_`）。
- **权限策略**：常规写操作归属 `write`，电源管理归属 `high_risk`，默认角色 `chief`、`guardian`、`operator`。
- **工具列表**：`pve_overview`（只读）、`pve_guest_detail`（只读）、`pve_node_info`（只读）、`pve_guest_backup_snap`（变更）、`pve_power_admin`（高危）。
- **客户端动作 (`clientActions`)**：支持由 Agent 在回复卡片中触发受控前端动作 `pve.open_vnc`、`pve.open_terminal`、`pve.guest_power`（均受白名单与操作审计保护）。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：`pve_hosts`。
- **备份路径 (`backupPaths`)**：无独立目录（主机配置随 SQLite 主库备份）。
- **健康检查**：`GET /api/pve/overview`（超时 `10000ms`）。
