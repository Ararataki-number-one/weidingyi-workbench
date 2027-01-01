# Undef · NodeLane Island 插件

桌面版将 `weidingyi_island.lua` 放在 `engines/island/bundled-plugins/`，由工作台启动的 Island 加载。在 Island 偏好设置中选择「Undef」即可预览当前卡片。

插件使用 Plugin API v1 和 LuaJIT 2.1，最低宿主版本为 0.4.2。每 2 秒直连[精简摘要](http://127.0.0.1:4318/api/island/summary?compact=1)，请求超时为 1500 毫秒，不使用代理或重定向。插件只使用计数、网速和负载。即使旧版 Hub 返回剪贴板或会话预览正文，插件也不会将其放入卡片、预览或活动状态。

胶囊显示活跃会话数和下载速度。若仅有后台任务在运行，会改为显示任务数。展开可查看 Codex 和 Antigravity 的活跃会话数、运行任务数、上下行速率、CPU 和 RAM 占用，还能在默认浏览器中打开本机工作台的「总览」「AI 会话」「远程控屏」或「设置」。

- 蓝色表示有活跃会话或运行任务，绿色表示空闲。若在 Island 中选择「按需」显示，开始运行时胶囊会自动出现。
- 灰色表示正在连接或离线。请确认本机 Hub 已启动。红色表示 Hub 响应异常。两种情况下都会清除上次读数并自动重试。

在仓库根目录运行 `node --test server/tests/island.test.mjs` 可检查路由和插件声明。本机有 `luajit` 或 `texluajit` 时还会运行模拟宿主，测试轮询、状态切换、隐私与按钮回调。Windows CI 直接使用安装包中的 LuaJIT 动态库。测试不会访问实际服务或启动浏览器。

独立安装时，在仓库根目录用上游 CLI 打包并验签，然后将生成的文件拖入 Island。

```powershell
island-cli.exe pack .\integrations\nodelane-island\weidingyi_island.lua --output .\weidingyi-island.island
island-cli.exe verify .\weidingyi-island.island
```
