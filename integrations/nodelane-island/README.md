# Undef · AI 指挥岛 0.5.0

桌面版从 `engines/island/bundled-plugins/weidingyi_island.lua` 加载插件。需要 NodeLane Island 0.4.15 或以上、Plugin API 1 和 LuaJIT。可在 Island 偏好设置的「Undef」页预览活动和提醒。

- 胶囊显示活跃 AI 数和下载速度。有运行任务时优先显示任务数。蓝点表示活跃，绿点表示空闲，灰点表示连接中或离线，红点表示摘要异常。
- 展开后可翻页。第一页显示 Codex、Antigravity、任务数、隧道状态和最多 3 个会话短标题。点击「中止任务」立即请求取消当前任务，点击「剪贴板发 Codex」立即让本机 Hub 将剪贴板文本提交给 Codex。请先确认内容，未确认提交结果时先打开「AI 会话」核实。
- 第二页显示 CPU、RAM、可用时的 GPU、上下行速度、隧道与 MeshCentral 状态。点胶囊的网速可直接进入此页。四个入口仅打开本机工作台对应视图。

「展开卡显示活跃会话」和「AI 任务完成/异常时弹出灵动岛提醒」默认开启。提醒带任务短标题，点击可打开 AI 会话。首次同步不会补发历史事件。共享屏幕时可分别关闭这两项。插件不保存会话、任务正文或剪贴板内容，也不记录请求响应。

插件每 2 秒直连 `http://127.0.0.1:4318/api/widgets/island-feed`，超时 1500 毫秒，不使用代理或重定向。仅在 404 时依次尝试 `/api/widgets/overview` 和 `/api/island/summary?compact=1`。旧版摘要仅显示可用指标，快发需要支持 `/api/ai/send-clipboard` 的 Hub。

在仓库根目录运行 `node --test server/tests/island.test.mjs`。安装 `luajit` 或 `texluajit` 后可运行模拟宿主测试。Windows CI 使用随包 LuaJIT 动态库。测试不会访问实际服务或启动浏览器。

独立安装时，在仓库根目录用上游 CLI 打包并验签，然后将生成的文件拖入 Island。

```powershell
island-cli.exe pack .\integrations\nodelane-island\weidingyi_island.lua --output .\weidingyi-island.island
island-cli.exe verify .\weidingyi-island.island
```
