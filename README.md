# Undef · 个人 AI 工作台 v0.5.0

**Undef** 在本机聚合 Codex 与 Antigravity 会话、任务和系统指标，也支持 Android 扫码配对、远程操作和可选的 Cloudflare Tunnel。

## Windows 三合一桌面版

Windows x64 需要 Node.js 24 或更高版本。选择 `weidingyi-desktop-setup.exe` 安装，或完整解压 `weidingyi-desktop-portable.zip` 后运行 `weidingyi.exe`。请保留同级的 `engines/`、`server/` 和 `web/`。

- Tauri 工作台管理本地服务和两个原生引擎。
- [NodeLane Island](integrations/nodelane-island/README.md) 通过 LuaJIT 插件显示 AI 活动、网速和负载。
- [DeskBox](integrations/deskbox/README.md) 提供 WinUI 3 桌面整理框。将随包的 QuickJS 小组件导入后，即可查看隧道状态和派发任务。

在「设置 → 应用更新与版本管理」中点击「检查更新」。有新版本时，选择「下载并自动更新重启」，工作台会校验安装包的 SHA-256，再启动安装程序。两个引擎随桌面版一起交付。

若旧版提示「更新进程未就绪」，请在[官方发布页](https://github.com/Ararataki-number-one/weidingyi-workbench/releases)核对目标版本和安装包 SHA-256，等当前任务完成后从托盘退出 Undef，运行校验通过的安装程序。原有桌面偏好会保留。

## 从源码构建

在仓库根目录运行以下命令。仅调试本地服务时，运行 `npm start` 后打开 [工作台](http://127.0.0.1:4318/)。

```powershell
git submodule update --init --recursive
node desktop/integrate.mjs
node --test
```

完整构建可在 GitHub Actions 手动运行 [Windows 工作流](.github/workflows/build-windows.yml)。推送到 `main` 或推送 `v*` 标签也会触发构建。

1. 两个 Windows 2025 作业按各自的上游提交和[补丁](patches/)缓存原生引擎。缓存未命中时，使用上游的 Rust 工具链和 .NET SDK 10.0.404 编译 Island 与 DeskBox Native AOT。每次构建都从当前提交打包并校验 Lua 插件和 QuickJS 小组件。
2. 桌面作业把引擎与插件放入 `desktop/src-tauri/engines/{island,deskbox}/`，执行 JavaScript 检查、Node.js 和 Rust 测试，再用 Tauri 2 生成 NSIS 安装包和便携包。
3. 从 `weidingyi-desktop-windows-x64` 下载两个文件。标签构建还会将它们上传到对应的 GitHub Release。Android 客户端由[独立工作流](.github/workflows/build-android.yml)构建。

本项目采用 [GPL-3.0-only](LICENSE)。上游来源、固定提交、补丁说明和许可见 [第三方声明](THIRD_PARTY_NOTICES.md)。
