# Undef · Windows 接入

在工作台仓库根目录解压。压缩包不含现有的三个业务 JS 文件或后端配置文件。先用 Node.js 24+ 检查再应用，GitHub Actions 会在临时检出目录自动执行接入。

```powershell
node desktop/integrate.mjs --check
node desktop/integrate.mjs
git diff -- web/js/app.js web/js/views.js web/js/deskbox.js server/config.mjs
```

脚本先检查所有锚点，只写入有变更的文件，保留 CRLF。重复运行可跳过已接入片段。如果本地已重构，按脚本中的前后对照调整对应锚点，并一并提交更新后的脚本，确保 CI 能识别。

- 在 app.js 定义 `const isDesktopApp = Boolean(window.__TAURI_INTERNALS__)`，仅原生分支动态导入 `./native-bridge.js`。初始化时移除模拟岛，执行 `(await native).connect(navigate)`。网页分支保留原来的 mountIsland 和 Service Worker。
- 在 app.js 的 SSE 回调中调用 `native.then(m => m.forward(name, data))`，保留原回调。原生布局保存改用 `await (await native).saveWeb(value, leaving)`。各窗口通过 BroadcastChannel 同步，Web Locks 串行合并同源客户端的写入。其他设备同时整份 PUT 仍可能覆盖状态。
- 在 views.js 的 settings(main) 开头，检测到桌面环境后执行 `import('./native-bridge.js').then(m => m.controls(main))`。在 deskbox.js 的 boxesChanged 更新映射后，同样按环境调用 `import('./native-bridge.js').then(m => m.syncBoxes())`。
- server/config.mjs 的 defaultDataDir 应读取 `process.env.SYMHUB_DATA_DIR || join(root, 'data')`。已支持时脚本跳过。

## 构建与运行

使用 Windows 10 22H2 或 Windows 11 x64、Rust stable MSVC、VS C++ 构建工具和 Windows SDK。安装版与便携版均使用系统 Node.js 24+ 和 WebView2。AI 工具、隧道和远控沿用原网关的配置及依赖。请检查原网关的自动隧道、远控、配对与任务审批设置。

```powershell
node --test server/tests/smoke.test.mjs
cd desktop/src-tauri
cargo test --locked
cd ..
npx --yes @tauri-apps/cli@2 build --bundles nsis
```

保持本机端口 4318 可用。复用已有网关时，该进程也必须提供新版 web 资源。数据默认写入 %LOCALAPPDATA%\WeidingyiWorkbench\data。仅本机回环源可访问原生桥。请仅运行可信的本地网关。便携版解压后从目录内启动 weidingyi.exe，不能只复制主程序。

## Windows 验收

1. 双击两次只保留一个托盘。关闭工作台后检查岛和盒子，切换自启并重新登录。
2. 在不同 DPI 显示器上拖出胶囊、重启恢复位置、拖回磁吸区。拖动和折叠盒子，检查 Win+D、全屏应用与主题切换。盒子采用 HWND_BOTTOM 和最小化恢复，Explorer 的显示桌面行为需按系统版本验证。
3. 增删映射、进入子目录、新建文件并检查 AI 工作目录。常用文档通过默认应用打开，脚本、程序、快捷方式和未知类型在资源管理器中选中。
4. 分别以已有和托管网关测试托盘退出，确认只清理本程序启动的进程树。
