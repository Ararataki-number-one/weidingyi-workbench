# Undef · DeskBox 原生组件 0.5.0

在 DeskBox 1.6+ 的格子工坊导入安装目录 `engines/deskbox/` 下的组件包，核对来源后点击「放到桌面」。两个组件可以独立安装。

| 组件包 | 胶囊与展开内容 |
| --- | --- |
| `weidingyi-workbench.dbxwidget` | 活跃 AI、任务与隧道徽章、网速、CPU / RAM、临时会话预览和快发 |
| `weidingyi-telemetry.dbxwidget` | 今日 Token、CPU 与隧道徽章。展开查看今日估算 USD、近 7 日累计 Token、CPU / RAM / GPU、上下行速度与 MeshCentral 状态，可刷新或打开远程控屏、机房设置 |

若显示离线，请确认本机 Hub 已启动，并在每个格子的「更多选项 → 组件设置 → 权限与安全」开启「局域网与本地服务」，然后刷新。无需命令执行或文件访问权限。两个实例每 15 秒分别轮询本机 `127.0.0.1:4318` 的 `/api/widgets/overview` 和 `/api/widgets/telemetry`。DeskBox 可缓存源响应，因此不回退到包含个人内容的完整概览。缺少 GPU 数据时显示「—」。

## 工作台操作与隐私

点击「显示标题」才会请求最近 3 个会话标题，约 30 秒后自动隐藏，也可手动隐藏。标题仅在临时视图中显示。桌面版默认使用 Alt + Space 显示或隐藏工作台，快捷键被其他软件占用时可能不可用。

输入任务后点击对应服务立即提交。「剪贴板发 Codex」会让本机 Hub 读取并发送当前剪贴板文本，组件只提交服务名。请先确认内容，避免发送敏感信息。DeskBox 可能保存输入草稿。若未确认提交结果，请在工作台核实后再重试。

## 桌面桥与打包

`install_deskbox_widget` 接受 `{ widgetId: "workbench" }`（默认）或 `{ widgetId: "telemetry" }`。`deskbox_command` 的 `action` 只接受 `studio`（格子工坊）、`new-widget`（新建文件盒）、`new-folder-mapping`、`toggle-widgets`、`open-storage`、`open-settings`。所查版本未提供全局搜索、剪贴板或一键整理的独立启动参数。

在仓库根目录执行 `node --test server/tests/deskbox-widget.test.mjs`。Windows CI 会分别打包并校验两个组件。手动打包可用 PowerShell，压缩包根目录只放清单和脚本。

```powershell
foreach ($id in 'workbench','telemetry') {
  $source = "integrations/deskbox/weidingyi-$id"
  Compress-Archive -LiteralPath "$source/manifest.json","$source/logic.js" -DestinationPath "weidingyi-$id.zip"
  Rename-Item -LiteralPath "weidingyi-$id.zip" -NewName "weidingyi-$id.dbxwidget"
}
```
