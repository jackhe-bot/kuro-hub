# Kuro Hub Desktop（高容错双模式跨平台客户端）

基于 **Electron 45+（内置 Node.js 24 + `node:sqlite`）** 打造的 Kuro Hub 跨平台桌面客户端，专门针对「断网、远端不可达、页面无响应、自签名证书」等套壳客户端常见痛点做了底层容错改造。

## 核心改造亮点（彻底告别“坏网页感”）

1. **常驻不死的本地原生外壳（App Chrome + 隔离 `WebContentsView`）**
   - 顶层窗口永远运行本地 `src/shell/index.html`，绝不依赖网络。
   - 业务页面运行在独立 `WebContentsView` 中，每个 Hub 使用独立 `session.fromPartition()` 隔离 Cookie 与缓存。
   - 任何异常发生时自动隐藏故障视口并切换到中文容错接管卡片，顶部切换栏与诊断面板始终 100% 响应。
2. **6 大异常全自动接管**
   - **断网 / DNS / 拒绝连接 / 5xx 网关异常**：自动中文诊断 + 指数退避后台探活（2s → 4s → 8s → 15s），恢复后自动无缝切回。
   - **加载超时看门狗（12s）**：主动中止无限转圈挂起，一键重试或切换至离线可用的本地单机模式。
   - **页面无响应（`unresponsive`）与渲染崩溃（`render-process-gone`）**：自动隔离故障视口，支持强制重载或重建，不拖垮主窗口。
   - **会话中途断网心跳检测**：每 12 秒探测 `/livez`，中途掉线时保留当前可见界面不粗暴清屏，同时在顶部弹出非侵入黄色重连条。
   - **离线外网字体快断**：离线或本地单机模式下自动拦截 `fonts.loli.net`、`s1.hdslb.com` 等外部字体 CDN，彻底消除无网首屏卡顿。
   - **自签名 HTTPS 证书 TOFU 信任**：拦截不受信任证书并展示 SHA-256 指纹供核对，确认后按 `host:port` 持久化信任，HTTPS / SSE / VNC WebSocket 一次打通。
3. **双模式零侵入集成**
   - **本地单机模式**：通过 `utilityProcess.fork()` 直接复用 Electron 内置 Node.js 24 运行 `homenet-hub/server/index.mjs`（零额外 Node Sidecar），数据存 `userData/data/`，外部插件存 `userData/extensions/`，升级客户端绝不丢数据。
   - **远端控制模式**：自由增删多台 NAS / HomeLab / VPS 实例，支持系统托盘常驻与 `Ctrl/Cmd + Shift + K` 全局唤起、`Ctrl/Cmd + Shift + S` 快速切实例。

## 快速运行与验证

```powershell
# 1. 安装依赖
npm install

# 2. 运行端到端真机自测（验证内置 Node 24、node:sqlite、外部扩展加载、故障接管、一键切回本地单机）
npm run smoke

# 3. 启动桌面客户端
npm start
```

## 打包跨平台安装包

```powershell
# Windows (.exe NSIS 安装包 + Portable 便携版)
npm run build:win

# macOS (.dmg arm64 + x64)
npm run build:mac

# Linux (.AppImage + .deb)
npm run build:linux
```

> 默认自动定位同级目录中的 `homenet-hub` 源码；如需指定其他路径，可设置环境变量 `KURO_HUB_SOURCE_DIR`。打包阶段仅执行只读拷贝，不会修改 `homenet-hub` 任何源码。
