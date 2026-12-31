<#
.SYNOPSIS
  SymHub Workbench - Phase 1 Interactive Upstream Sidecar Setup Helper
  Checks installed upstream tools and lets you selectively install or open official download pages.
  Never performs unattended installations without explicit user selection.
#>

$ErrorActionPreference = 'Continue'
$manifestPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'upstream-manifest.json'

function Test-ToolCmd($cmd) {
  return [bool](Get-Command $cmd -ErrorAction SilentlyContinue)
}

Write-Host "`n============================================================" -ForegroundColor Cyan
Write-Host "  SymHub Workbench · Phase 1 开源组件拼装与环境检查" -ForegroundColor Cyan
Write-Host "============================================================`n" -ForegroundColor Cyan

$checks = @(
  @{ Name = 'Node.js 24+';      Cmd = 'node';        Install = 'winget install OpenJS.NodeJS.LTS' },
  @{ Name = 'Codex CLI';        Cmd = 'codex';       Install = 'npm install -g @openai/codex@latest' },
  @{ Name = 'Tailscale VPN';    Cmd = 'tailscale';   Install = 'winget install Tailscale.Tailscale' },
  @{ Name = 'Glances Monitor';  Cmd = 'glances';     Install = 'pip install "glances[web]"' },
  @{ Name = 'Cloudflared';      Cmd = 'cloudflared'; Install = 'winget install Cloudflare.cloudflared' },
  @{ Name = 'RustDesk';         Cmd = 'rustdesk';    Install = 'winget install RustDesk.RustDesk' }
)

foreach ($item in $checks) {
  $ok = Test-ToolCmd $item.Cmd
  $tag = if ($ok) { '[已安装]' } else { '[未安装]' }
  $color = if ($ok) { 'Green' } else { 'Yellow' }
  Write-Host ("{0,-10} {1,-18} -> {2}" -f $tag, $item.Name, $item.Install) -ForegroundColor $color
}

Write-Host "`n推荐融合的原生桌面 / Web 伴生项目（零 Fork 安装）：" -ForegroundColor Cyan
Write-Host "  1) NodeLane Island (灵动岛)  : https://github.com/Wy2926/nodelane-island/releases"
Write-Host "     -> 安装后把 integrations\nodelane-island\symhub_island.lua 拖入岛屿即可互通"
Write-Host "  2) DeskBox (真实文件夹桌面盒): https://github.com/Tianyu199509/DeskBox/releases"
Write-Host "     -> 安装后导入 integrations\deskbox\symhub-widget\ 即可联动 AI 与电脑状态"
Write-Host "  3) MeshCentral (浏览器远控)  : npm install -g meshcentral && npx meshcentral"
Write-Host "  4) Farfield (Codex 远程 Web) : https://github.com/achimala/farfield"
Write-Host "  5) Porta (Antigravity PWA)   : https://github.com/L1M80/porta"
Write-Host "  6) QuickDesk (AI 原生远控)   : https://github.com/barry-ran/QuickDesk/releases"

Write-Host "`n操作菜单：" -ForegroundColor Cyan
Write-Host "  [1] 安装 Tailscale（强烈推荐：手机安全连回家里电脑）"
Write-Host "  [2] 安装 Glances（完整硬件 REST API 采集器）"
Write-Host "  [3] 后台快速启动 Glances Web API (http://127.0.0.1:61208)"
Write-Host "  [4] 打开 NodeLane Island & DeskBox 官方 Release 下载页"
Write-Host "  [5] 启动 SymHub Workbench 一体化工作台"
Write-Host "  [Q] 退出"

$choice = Read-Host "`n请输入选项"
switch ($choice.ToUpperInvariant()) {
  '1' { winget install Tailscale.Tailscale }
  '2' { pip install "glances[web]" }
  '3' { Start-Process -FilePath "glances" -ArgumentList "-w --bind 127.0.0.1 -p 61208" -WindowStyle Minimized; Write-Host "Glances started on http://127.0.0.1:61208" -ForegroundColor Green }
  '4' {
    Start-Process "https://github.com/Wy2926/nodelane-island/releases"
    Start-Process "https://github.com/Tianyu199509/DeskBox/releases"
  }
  '5' {
    $rootDir = Split-Path -Parent $PSScriptRoot
    Start-Process -FilePath "cmd.exe" -ArgumentList "/c start-symhub.cmd" -WorkingDirectory $rootDir
  }
  default { Write-Host "已退出。随时可运行 start-symhub.cmd 启动工作台。" }
}
