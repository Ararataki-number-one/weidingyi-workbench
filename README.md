# 未定义 · 个人 AI 工作台 (Weidingyi Workbench)

本地优先（Local-First）、零 Fork 伴生融合的个人 AI 工作台与跨端远控系统：

- **Windows 原生桌面融合（方案 A 零 Fork 伴生）**：
  - 官方原版 **[NodeLane Island](https://github.com/Wy2926/nodelane-island)** 屏幕顶部灵动岛 + 原生 Lua 桥接插件（`integrations/nodelane-island/symhub_island.lua`）
  - 官方原版 **[DeskBox](https://github.com/Tianyu199509/DeskBox)** Win11 真实文件夹整理框与桌面小组件 + 自定义 `.dbxwidget` 控制台（`integrations/deskbox/symhub-widget/`）
- **双引擎 AI 会话聚合与远程指令**：
  - 实时读取本地 **Codex CLI** 与 **Antigravity** 全部历史会话、Token 统计与工具调用记录
  - 手机端远程发消息、自动上下文续聊、SSE 实时流式输出与 SQLite FTS5 全局记忆检索
- **真·远程控屏与硬件遥测**：
  - 零二次登录实时交互触屏控屏（左键/双击/右键/滚轮/快捷键/中文直输）
  - 官方 **[MeshCentral](https://github.com/Ylianst/MeshCentral)** HTTP + WebSocket 反向代理内嵌（完整远程桌面、文件传输、终端）
  - 原生 Windows CPU / 内存 / 磁盘 / GPU / 网速 / 进程采集 + 可选 Glances REST API
- **外网免 VPN 直连 & 上游更新雷达**：
  - 内置 **Cloudflare Tunnel**（支持永久命名隧道与临时隧道），自动生成「外网 HTTPS + 局域网备用」二合一配对二维码，外部流量严格要求 Bearer Token / HttpOnly Cookie
  - 内置 12 项开源上游版本雷达与 7 项适配器契约冒烟自检
- **独立原生 Android 客户端（`dev.weidingyi.workbench`）**：
  - 纯 Kotlin + Jetpack Compose，内置三套 SymHost 主题（原装极简浅色 / 曜石深色 / 暖砂创作者）、离线 CameraX + ZXing 扫码配对、局域网/外网自动故障转移、触屏控屏、MeshCentral 内嵌与前台 SSE 任务通知。

## 快速开始（桌面端）

环境要求：Windows 10/11 + Node.js `>= 24.0.0`（零外部 npm 依赖）。

```powershell
# 启动本地工作台（默认监听 0.0.0.0:4318）
npm start

# 运行自动化测试
npm test

# 配置 Windows 登录静默自启
powershell -ExecutionPolicy Bypass -File .\scripts\setup-autostart.ps1
```

## 原生桌面伴生插件

- **DeskBox**：打包 `integrations/deskbox/symhub-widget/` 为 `.dbxwidget` 后在 DeskBox Widget Studio 中导入。
- **NodeLane Island**：参见 `integrations/nodelane-island/README.md` 打包并拖入灵动岛导入。

## Android 客户端构建

源码位于 `android/`，推送至 GitHub 后由 `.github/workflows/build-android.yml` 自动构建并发布可安装 `.apk`。
