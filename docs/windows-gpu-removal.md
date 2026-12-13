# Windows GPU 直通移除执行记录（2026-11-29）

当前状态更新：Windows最小官方Balloon驱动/服务已由根代理通过浏览器VNC安装，QMP DRIVER_OK与实时统计均有效；已在线设置8–12GiB范围并验证实际回收，CDROM已恢复为空。下文先前“驱动未启动”等为阶段历史；最终结果见 [windows-balloon-execution.md](windows-balloon-execution.md)。

已按用户“远程桌面没有收益就移除”的条件授权完成。根代理通过浏览器 VNC 确认 AMD Radeon(TM) Graphics 为 Error、Microsoft 基本显示适配器为 OK，且只有 console 会话、RDP 没有活跃登录后，授权本子任务只删除 GPU 和音频直通。

## 操作及核验

1. 备份完整 VM103 配置、原始 QEMU 启动参数、QMP status/balloon/PCI、五台 VM 的 PID/uptime，保存在 PVE `/root/homenet-windows-gpu-remove-20261129/`，敏感完整配置仅 root 可读。
2. 在线执行 `qm set 103 --delete hostpci0,hostpci1`，确认只有这两项进入 pending 删除，当前运行配置与全部快照配置不变、未热拔设备。
3. 根代理通过浏览器 VNC 点击 Windows 开始菜单 → 电源 → 关机；00:42:47 观察到正常 stopped。没有使用强停、reset 或重启 PVE。
4. 停机后 effective 配置已排除两设备，但 `qm showcmd` 仍引用尚未提交的 current 配置，启动前检查因此拦截了一次。仅在 stopped 状态再次提交相同两项删除，完整配置（包括快照）与备份逐项比较，差异仅为当前配置的两条 hostpci 消失。
5. 根代理明确授权后执行 `qm start 103`；新 PID 2931943，实际启动参数没有 vfio-pci/hostpci，仍有 `VGA,id=vga,bus=pcie.0,addr=0x1`。CPU、最大内存 12288 MiB、磁盘、网络、EFI、TPM、VGA 设置及其他 VM 未改。
6. 00:45:02，10.0.0.105 的 RDP 3389 TCP 已恢复。其余 VM100/101/102/104 PID 与连续运行时长均保持，没有重启。

`qm start` 正常完成但提示已有 EFI 磁盘未标 `ms-cert=2023k`；未执行证书注册、BitLocker 操作或修改 TPM 状态，没有扩大到固件维护。

## 内存效果与剩余驱动条件

- 移除前 VmLck 约 12.00 GiB；新实例启动 64 秒后 VmLck 仍为 0，说明原 VFIO 全额锁页已解除。
- 但 Windows 开机触碰页后，QEMU RSS 仍约 12.04 GiB。不能把“解除锁页”宣传成“立即释放了 12 GiB 驻留内存”。
- QMP 对气球设备查询返回 `started=false`、设备状态空、guest-features 为空，确认 Windows 客户机没有启动 VirtIO Balloon 驱动；不只是少了统计服务。
- GPU 删除后已经具备后续通过气球驱动回收的技术条件，但需要先安装/启用可信的官方 VirtIO Balloon 驱动及统计服务，再验证 DRIVER_OK 和真实回收。仅设置最小内存不会修复未启动的驱动。
- 本子任务按根代理边界未新增驱动、未改 Windows 最小/最大内存、未改宿主 VFIO 绑定或任何代理。Windows 接下来的驱动/统计修复由根代理继续协调。

机器可读证据：`windows-gpu-removal-verification.json`。原始启动参数不在用户可见报告中展示，保留在 root 私有备份供回滚审计。
