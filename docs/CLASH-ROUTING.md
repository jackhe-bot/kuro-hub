# Clash 分流与 DNS

新增订阅可通过「规则与模板」选择规则组组合，详见 [规则分组和组合模板](RULE-TEMPLATES.md)。下文的 `settings.customDirectDomains` 继续用于原有标准/极简兼容模板；组合模板改用其所选分组中的域名和网段。

## 规则优先级

1. `settings.customDirectDomains` 中的公司、家庭域名直连，优先于广告规则、国内规则与最终代理规则。子域名自动包含；域名去重并规范化。
2. 本地域名 `localhost`、`.local`、`.lan`、`.home.arpa`、`.ts.net` 直连。
3. 私有 IPv4、`100.64.0.0/10`、链路本地和组播地址直连；IPv6 回环、`fc00::/7`、`fe80::/10` 与组播地址同样直连。
4. 标准模板保留广告拦截；AI、Google/YouTube、GitHub 的主要资源域名优先使用 PROXY。
5. 国内服务与 CN IP 直连，未命中的流量使用 PROXY。

`10.0.0.0/24`、Docker 的 `172.16.0.0/12` 子网、公司 VPN 的 `10.0.0.0/8` 子网均被上述私有网段覆盖。`DIRECT` 表示交给系统路由；不会代替 Tailscale 子网路由审批、建立公司 VPN 或自动新增路由。

## DNS

- 自定义直连域名及本地域名不分配 fake IP，DNS 跟随系统，保留 VPN 下发的内部解析能力。
- 不将公司 DNS 固定成某个内网服务器地址，也不绑定 Windows 的 `WLAN` 接口，避免换网络后失效。
- 普通域名及代理节点地址使用公共 DoH；主要国外服务和 fallback 通过 PROXY 请求 DoH。
- `settings.baseUrl` 中的订阅站点域名使用公共 DoH 的精确匹配，优先于家庭域名通配解析。这仅影响使用本配置的 Mihomo DNS；不能覆盖客户端首次导入前的系统 DNS。
- 规则提供器的 `.list` 文件明确声明 `format: text`，避免按 YAML 解析文本规则集。

## 当前实例（2026-11-28）

`customDirectDomains` 配置为 `lab.example.com` 与 `corp.example.net`，覆盖家庭域名、公司域名和 `vpn.corp.example.net`。

公司私有系统须先连接公司 VPN；在未连接 VPN 的环境中，只能验证规则命中和公开 VPN 入口解析，不能据此宣称公司内网应用已经连通。

本机 Clash Verge 的全局 Merge 若存在旧 DNS 覆写，需要同步这些 DNS 策略。修改后保留已有节点凭据、端口、TUN 参数与当前节点选择，并使用 Mihomo `-t` 校验后热加载。订阅源本身持久保存新规则，后续更新无需重复手工添加。

## 验证

- `node --test tests/clash-routing.test.mjs`：优先级、私有网段、分流 DNS、文本规则集格式。
- 使用实际 Mihomo 内核对生成的完整配置执行 `-t` 校验。
- 从公网重新拉取订阅，确认域名规则、DNS、节点与流量响应头完整。

## 本次部署验证

17 项单元测试、11 组端到端测试及实际 Mihomo v1.19.33 配置校验通过。订阅源已部署，服务器自定义直连域名已保存；本机当前订阅缓存、全局 Merge 与运行配置已同步并热加载，保留 Japan 选择。Google 经 TUN/显式代理、公网订阅和家庭服务访问均已验证。公司 VPN 尚未连接，未宣称公司内部服务已实测可达。

部署通过复用原应用镜像的既有依赖完成，仅替换订阅生成代码和包元数据；常规源码与测试、文档同步保存。服务器备份：/opt/docker/homenet-hub/backups/clash-routing-20261128T150152Z。
