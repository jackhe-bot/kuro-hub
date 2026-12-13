# Ubuntu 102 内存占用诊断

检查时间：2026-11-29 00:17–00:23（北京时间）。主机：10.0.0.12；运行约 48 天。本次仅做只读检查，没有改配置、停服务、重启或清缓存。

## 结论

Ubuntu 的主要实际服务开销是 GitLab 和两层模型网关，不是某个未知程序占满 16 GiB。首轮快照系统总内存 15.617 GiB，可用 9.430 GiB，按 `MemTotal-MemAvailable` 的系统压力口径已用 6.187 GiB。原面板按“总内存减完全空闲页”统计，会把约 9 GiB 可回收缓存也算进占用。

全进程按 PSS 分摊共享页后合计 **5.767 GiB**；简单累加 RSS 会错误得到 **8.707 GiB**。下列各服务 PSS 没有重复计数，可以相加；不能再把同一服务的容器用量或文件缓存重复加进去。

## 服务明细（PSS，已分摊共享内存）

| 服务 | PSS / GiB | 说明 |
| --- | ---: | --- |
| GitLab 容器 | 3.663 | 最主要开销，占全进程 PSS 约 64% |
| model-gateway.service | 0.554 | 4400 前端模型网关，含 Prisma 子进程 |
| deepseek-direct.service | 0.496 | 4401 本机 DeepSeek 后端 |
| systemd-journald.service | 0.207 | RSS 0.376 GiB，PSS 0.207 GiB，私有页仅约 47 MiB；其 cgroup 还含日志文件缓存 |
| dsh-feishu.service | 0.200 | 飞书入口 Python 进程 |
| 其余所有进程 | 0.647 | Chromium、Docker/containerd、1Panel、系统服务等 |
| **合计** | **5.767** | 与全 /proc/*/smaps_rollup PSS 求和对账 |

### GitLab 的 3.663 GiB 去向

| 组件 | PSS / GiB |
| --- | ---: |
| Puma 主进程与两个 worker | 1.912 |
| Sidekiq 主处理进程 | 1.040 |
| Gitaly | 0.244 |
| 数据库、Redis、Workhorse、Registry、其他 | 0.467 |

已核实生成配置为 `workers 2`、线程 `4,4`；Omnibus 配置已设置 Puma worker=2、Sidekiq concurrency=10（并有 max_concurrency=10）、Prometheus monitoring=false。不是默认监控全开造成的额外消耗。容器目前未设硬内存上限。

GitLab 的 cgroup memory.current 约 4.374 GiB，其中包含约 0.865 GiB 文件缓存及 0.204 GiB 内核记账；Docker stats 会扣除不活跃文件缓存，所以它显示约 3.7 GiB。这和 PSS 是不同口径，不能把两者相加。

### 两个 LiteLLM 是否重复

不是两个重复 worker。4400 的前端网关提供多种模型与鉴权；其中 DeepSeek 两个别名的上游明确指向 `127.0.0.1:4401`，再由 deepseek-direct 连接 DeepSeek。它们是前后两层服务，分别占约 0.55 / 0.50 GiB。直接关闭后端会令当前 DeepSeek 路径失败。

两份服务自 11 月 26 日启动；两次相隔约 2 分钟的 PSS 采样完全一致，cgroup 现用分别约 564 / 511 MiB，峰值约 613 / 578 MiB。当前没有持续增长证据。

## 物理内存对账：缓存为什么这么多

下表来自同一份 meminfo，将 tmpfs 从文件缓存中扣除。它解释物理页去向，和上述服务 PSS 属于不同维度，不能交叉相加。

| 内存类别 | GiB |
| --- | ---: |
| 匿名内存（主要为程序数据） | 4.976 |
| 共享内存 / tmpfs | 0.175 |
| 文件页缓存与 buffers（已扣除 tmpfs） | 5.365 |
| 可回收内核对象缓存 | 3.703 |
| 不可回收 slab | 0.441 |
| 完全空闲页 | 0.701 |
| 页表 | 0.049 |
| 内核栈 | 0.014 |
| per-CPU 分配 | 0.024 |
| vmalloc 已用 | 0.044 |
| 其他内核及记账差额 | 0.126 |
| **总计** | **15.617** |

可回收 slab 约 **3.703 GiB**，其中 ext4_inode_cache 约 **2.755 GiB**、dentry 约 **0.551 GiB**。这对应约 250 万缓存 inode、308 万目录项；根文件系统本身已使用约 311 万 inode。长期运行并反复访问大量仓库/项目文件会留下这些可回收文件元数据缓存。不能把它当作 GitLab Ruby 进程额外私有内存或内存泄漏。

系统保留一部分缓存/低水位页，因此 `MemTotal-MemAvailable` 不必与“全部 PSS 加某个内核差值”精确相等。判断客户机是否缺内存优先看可用内存、PSI、换页和 OOM。

## 压力与泄漏判断

- 内存 PSI some/full 的 avg10、avg60、avg300 均为 0。
- vmstat 四个样本中 swap-in / swap-out 都为 0，没有持续换页。
- swap 中约 345 MiB 是已换出的冷页，不能据此认定当前缺内存。
- 可用内存在检查期间约 9.1–9.5 GiB；短期工作负载会波动。
- 查询近 7 日可用内核日志，没有 OOM / killed-process 记录。
- GitLab 和模型网关组件短期稳定，目前无内存泄漏证据；没有长期监测序列，不能据此保证未来不存在缓慢增长。

## 可实施优化与代价（未执行）

1. **先解决 PVE 宿主分配余量。** Ubuntu 内部约 9 GiB 可用，而宿主仅余约 0.75 GiB；应由主任务核对 Balloon、固定分配与 PCI 直通后决定回收范围。这比清客户机缓存更直接。
2. **GitLab Puma 单进程作为可选方案。** 官方内存受限指南允许 workers=0，官方实测一般减少约 100–400 MB；这里不能凭删除两份 worker 的 RSS 推算节省 2 GB，因为存在共享页。吞吐会降低，当前 Puma 文档仍标为实验特性，应在合适窗口测试和回归；不建议为一个无压力客户机立刻改生产 GitLab。
3. **Sidekiq 已是 10 并发，不再重复优化。** 降到 5 可能减少任务峰值，但会延长队列处理时间，无法承诺常驻内存下降多少。
4. **两层 LiteLLM 的合并仅可作为后续架构优化。** 若将 DeepSeek 配置与鉴权兼容地并入前端，理论上可省约 0.5 GiB 常驻开销；必须验证模型、流式输出、重试、限流/配额，不能直接关掉一份。当前代理冻结政策下本次不更改。
5. **不要设置定时 drop_caches 或强制清理工作集。** 这样只会把正常文件缓存变为下次磁盘重读，不减少 GitLab/模型网关的真实工作集。journald 的 cgroup 峰值多含文件缓存，也不能按 RSS 400 MB 直接判定需要杀进程。

官方依据：[GitLab 内存受限配置](https://docs.gitlab.com/omnibus/settings/memory_constrained_envs/)、[Puma 配置与单进程注意事项](https://docs.gitlab.com/administration/operations/puma/)。
