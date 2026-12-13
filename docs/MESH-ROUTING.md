# 域名与子网分流规则

设备详情中的“分流规则”会实际应用 Headscale Split DNS 和子网审批。旧版域名备注已改为可下发的域名策略。

## 页面操作

1. 配置私有网段、规则名称、生效域名（含子域名）以及该域名使用的 DNS 服务器 IP，逗号分隔。默认 DNS 为 1.1.1.1 / 1.0.0.1；内部专用域名可指定可达的公司 DNS。
2. 勾选批准，点击“保存并应用规则”。域名进入 Headscale 的 `dns.nameservers.split`，其他域名保留客户端原有 DNS（global 为空、override_local_dns 为 false）。域名状态显示控制端的真实配置。
3. 公司示例：corp.example.net → 指定 DNS；gitlab.corp.example.net 解析到 10.200.0.52 → 公司网关 10.0.0.0/8；同域名解析出的公网地址不因这条规则被强制送入公司。
4. 取消批准或移除域名并保存，会撤销对应 DNS 策略（其他规则仍可能覆盖）。没有域名的规则只管理子网审批。新增网段仍需网关设备发布，页面提供保留现有发布网段的命令。

域名策略下发至整个组网。客户端必须接收 DNS 和子网路由：Windows/Linux 可运行 `tailscale set --accept-dns=true --accept-routes=true`；iPad/iPhone 中开启 Use Tailscale DNS 和子网路由。控制端无法证明每台客户端均已接收，应用状态不等于端到端连通性测试。

域名分流策略只允许关联 RFC1918 / IPv6 ULA 私有网段，避免将公网响应变成公司路由；普通不带域名的子网规则仍按 CIDR 路由。全部 IP 按最长前缀匹配，直接访问 10.x 地址也继续支持；客户端本地路由、代理、其他子网路由和默认出口节点会影响实际路径。规则不改 DNS 应答、不做断线自动回退、不改现有代理。

## 配置下发与恢复

Headscale 0.29.7 无运行时 DNS 配置 API；SIGHUP 只重载 ACL。因此仅当 DNS 内容变化时，受限 helper 校验配置、备份、原子写入并重启 Headscale（含内置 DERP），健康检查失败自动恢复。名称编辑及无 DNS 变化的路由审批不触发此重启。其他代理与中继服务不在操作范围。

HomeNet Hub 通过专用 SSH key 调用 forced-command helper，只能提交 status/apply JSON，不能执行任意命令、转发端口、使用 PTY 或 Agent。公钥配置 `restrict,command="/usr/bin/python3 /usr/local/libexec/homenet-mesh-dns.py"`；主机密钥固定校验，私钥不进入数据库或返回给浏览器。

环境变量：`HEADSCALE_DNS_HOST`、`HEADSCALE_DNS_KEY_FILE`、`HEADSCALE_DNS_KNOWN_HOSTS_FILE`。将 key 与 known_hosts 只读挂载。helper 依赖系统 Python3 + PyYAML，状态目录 `/var/lib/homenet-mesh-dns`，脚本位于 `/usr/local/libexec/homenet-mesh-dns.py`。

helper 保留非管理来源的 Split DNS 条目、全部非 DNS 配置、MagicDNS；拒绝覆盖控制端或 MagicDNS 所在父域，拒绝覆盖已被外部修改的管理条目。使用 flock 和配置摘要防止覆盖外部修改；应用失败恢复配置与路由审批。若恢复未确认，API 明确报告并要求刷新核实。

## 预览与 API

预览命中实际 Split DNS 时使用该域名配置的服务器解析 A/AAAA，逐个展示 IP 的控制端选路；其他域名用管理服务器 DNS。预览不会访问网页/端口，最长域名后缀和最长 IP 前缀优先。离线与未发布状态单独显示。

所有接口继承登录与跨域保护：GET/POST `/api/mesh/nodes/:id/routing-rules`、POST `/api/mesh/validate-routing-rule`、POST `/api/mesh/routing-preview`。保存需传 `revision`，DNS 变更还需 `dnsRevision`。所有规则应用串行化，保留默认出口审批，失败产生审计记录。

`mesh_routing_rules` 保存配置（cidr、label、domains、nameservers、enabled）；Headscale 仍是实际发布、审批、DNS 下发的来源。旧数据的 domains 在下一次保存时成为真实策略；不会仅因读取旧备注就自动下发。

## 验证

运行 `npm test`；在有 PyYAML 的 Linux 环境运行 `python3 tests/headscale-dns-helper.test.py`。测试覆盖域名边界、配置冲突、私有/公网区分、DNS 应用、撤销、失败恢复、版本冲突与权限。线上需再检查 `tailscale dns status`、实际 DNS 应答、私有与公网 IP 的路由，以及业务请求。
