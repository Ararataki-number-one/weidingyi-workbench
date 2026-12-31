# Undef · AI 工作台小组件

在 DeskBox 1.6+ 的 Widget Studio 中导入 `engines/deskbox/weidingyi-workbench.dbxwidget`，允许脚本运行和本地网络访问（LocalNetwork），然后添加到桌面。无需开启命令执行权限。

DeskBox 每 15 秒读取一次[本机概览](http://127.0.0.1:4318/api/overview)，也可点「刷新状态」。胶囊显示活跃 AI、运行任务和隧道状态，展开后可查看上下行速率及 CPU / RAM 占用。「打开 Undef」会打开本机工作台。

输入任务后，点击「发给 Codex」或「发给 Antigravity」会立即向本机 `/api/ai/send` 提交。请先在工作台配置目标服务。若未确认提交结果，请检查任务列表，避免重复发送。DeskBox 可能保存输入草稿和数据源缓存，请避免输入敏感信息。

## 从源码打包

在仓库根目录用 PowerShell 执行。压缩包根目录应直接包含 `manifest.json` 和 `logic.js`。

```powershell
node --check integrations/deskbox/weidingyi-workbench/logic.js
Get-Content integrations/deskbox/weidingyi-workbench/manifest.json -Raw -Encoding utf8 | ConvertFrom-Json
Compress-Archive -Path integrations/deskbox/weidingyi-workbench/* -DestinationPath weidingyi-workbench.zip
Rename-Item weidingyi-workbench.zip weidingyi-workbench.dbxwidget
```
