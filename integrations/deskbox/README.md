# Undef · AI 工作台小组件

在 Undef 设置中点击「安装 Undef AI 小组件」，或在 DeskBox 1.6+ 的格子工坊中导入 `engines/deskbox/weidingyi-workbench.dbxwidget`。核对来源后点击「放到桌面」。

若首次使用显示离线，点击桌面格子的「更多选项 → 组件设置… → 权限与安全」，为该实例开启「局域网与本地服务」并确认。回到桌面点「刷新状态」。无需授予命令执行或文件访问权限。

DeskBox 每 15 秒读取一次[小组件概览](http://127.0.0.1:4318/api/widgets/overview)。胶囊显示活跃 AI、运行任务和隧道状态，展开后可查看上下行速率及 CPU / RAM 占用。请配合新版 Hub 使用。旧版 Hub 不提供这个接口，小组件会显示离线，以免将含有会话、剪贴板预览和隧道地址的完整概览写入数据源缓存。

点击「显示标题」临时查看最近 3 条会话的标题和状态。约 30 秒后自动隐藏，也可点击「隐藏标题」。仅在点击时请求标题。

输入任务后，点击「发给 Codex」或「发给 Antigravity」会立即向本机 `/api/ai/send` 提交。请先在工作台配置目标服务。若未确认提交结果，请检查任务列表，避免重复发送。DeskBox 可能保存输入草稿和数据源缓存，请避免输入敏感信息。

## 从源码打包

在仓库根目录用 PowerShell 执行。压缩包根目录应直接包含 `manifest.json` 和 `logic.js`。

```powershell
node --check integrations/deskbox/weidingyi-workbench/logic.js
Get-Content integrations/deskbox/weidingyi-workbench/manifest.json -Raw -Encoding utf8 | ConvertFrom-Json
Compress-Archive -Path integrations/deskbox/weidingyi-workbench/* -DestinationPath weidingyi-workbench.zip
Rename-Item weidingyi-workbench.zip weidingyi-workbench.dbxwidget
```
