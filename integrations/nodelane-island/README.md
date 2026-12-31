# Undef · NodeLane Island 插件

桌面版将 `weidingyi_island.lua` 放在 `engines/island/bundled-plugins/`，由工作台启动的 Island 加载。在 Island 偏好设置中选择「Undef」即可预览当前卡片。

插件使用 Plugin API v1 和 LuaJIT 2.1，最低宿主版本为 0.4.2。每 2 秒直连[本地摘要](http://127.0.0.1:4318/api/island/summary)，请求超时为 1500 毫秒，不使用代理或重定向。胶囊显示活跃会话数与下载速度，展开可查看两种 AI 的会话数、任务、上下行速率和 CPU / RAM 占用。

出现「Undef · 离线」时，先确认本机服务已启动并能访问摘要。恢复连接后会自动刷新。按钮仅打开[本机工作台](http://127.0.0.1:4318/)。插件不会显示剪贴板或会话预览正文。

独立安装时，在仓库根目录用上游 CLI 打包并验签，然后将生成的文件拖入 Island。

```powershell
island-cli.exe pack .\integrations\nodelane-island\weidingyi_island.lua --output .\weidingyi-island.island
island-cli.exe verify .\weidingyi-island.island
```
