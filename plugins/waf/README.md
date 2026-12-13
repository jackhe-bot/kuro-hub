# 应用防火墙 WAF（`waf`）

## 1. 简介与协议类型

- **插件 ID**：`waf`
- **协议类型**：`native-fullstack`
- **所属分类**：`infra`
- **默认启用**：`false`
- **功能概述**：对接边缘 ModSecurity / Coraza WAF 引擎，提供引擎健康监测、站点防护路由热同步、拦截趋势可视化，并内置 WAF 攻击异常主动巡检器，在高频攻击或异常规则命中时自动推送安全研判告警。

## 2. 提供与消费的能力（Capabilities）

| 方向 | 能力标识 | 说明 |
| --- | --- | --- |
| 提供 (`provides`) | `waf.modsecurity` | 提供边缘 WAF 防护状态检查、路由同步与攻击事件源 |
| 消费 (`consumes`) | `secret-store` | 通过 Vault 托管路由热同步鉴权令牌 |
| 强依赖 (`requires`) | 无 | 可独立巡检或与 `openlucky` 联动实现零中断切换 |

## 3. Tab 导航与首页卡片默认布局

### 导航项

- **导航区域 (`nav.zone`)**：`hidden`（管理入口内聚于 `openlucky` 反代与证书视图的 WAF 标签页，拦截事件汇聚至 `logs` 与 `agent-inbox`）。

### 首页卡片

| 卡片 ID | 标题 | 默认启用 | 槽位 (`slot`) | 尺寸 | 渲染模式 / 模板 | 刷新周期 |
| --- | --- | --- | --- | --- | --- | --- |
| `waf-kpi` | WAF 防护与拦截 | `false` | `hero-kpi` | `sm`（允许 `sm`/`md`） | `declarative` / `stat-kpi` | 30 秒（聚焦刷新） |

## 4. 配置项、环境变量与密钥（Vault）

| 配置键 (`key`) | 环境变量 (`env`) | 类型 | 必填 | Vault 托管 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `wafHealthUrl` | `WAF_HEALTH_URL` | `url` | 否 | 否 | WAF 引擎健康探针地址 |
| `wafPublicUrl` | `WAF_PUBLIC_URL` | `url` | 否 | 否 | 可选外部 WAF 管理面板地址 |
| `wafRoutesFile` | `WAF_ROUTES_FILE` | `string` | 否 | 否 | 共享挂载的 WAF 路由配置文件路径 |
| `wafSyncUrl` | `WAF_SYNC_URL` | `url` | 否 | 否 | 触发 WAF 配置热重载的同步 API 地址 |
| `wafSyncToken` | `WAF_SYNC_TOKEN` | `string` | 否 | 是（`token`） | 路由同步接口 Bearer 密钥 |

## 5. 暴露的 MCP 工具与 Agent 主动接入能力

- **MCP 命名空间**：`waf`（默认关闭，兼容前缀：`waf_`）。
- **权限策略**：防护模式切换归属 `high_risk` 作用域，默认授权角色 `guardian`、`operator`。
- **工具列表**：`waf_status`（只读）、`waf_sync_routes`（变更）、`waf_toggle_protection`（高危）。
- **Agent 主动巡检 (`proactiveSource`)**：
  - 巡检源 `waf-attack-anomaly-monitor` 每 2 分钟扫描拦截摘要与安全事件，按 `dedupe_hash` 去重并向收件箱推送异常告警。
  - 收件箱快捷动作支持一键跳转 `logs` 排查或分派给 `guardian`（安全守卫）执行深度研判。

## 6. 数据表、备份路径与健康检查

- **SQLite 数据表**：复用 `security_events` 与 `security_event_clear_marks` 记录攻击事件与清理标记。
- **备份路径 (`backupPaths`)**：无独立目录（路由文件如位于外部卷请配合基础设施编排管理）。
- **健康检查**：`GET /api/openlucky/waf`（超时 `8000ms`）。
