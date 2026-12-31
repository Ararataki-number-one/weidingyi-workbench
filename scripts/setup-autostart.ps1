param(
  [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$rootDir = Split-Path -Parent $PSScriptRoot
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$valueName = 'WeidingyiWorkbench'
$desktopDir = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktopDir 'Undef 工作台.url'

if ($Remove) {
  Remove-ItemProperty -Path $runKey -Name $valueName -ErrorAction SilentlyContinue
  Write-Host "Removed autostart registry entry: $valueName" -ForegroundColor Yellow
  exit 0
}

$nodeExe = (Get-Command node).Source
$serverScript = Join-Path $rootDir 'server\index.mjs'
$psCmd = "powershell.exe -NoProfile -WindowStyle Hidden -Command `"Set-Location '$rootDir'; & '$nodeExe' '$serverScript'`""

Set-ItemProperty -Path $runKey -Name $valueName -Value $psCmd
$urlContent = "[InternetShortcut]`r`nURL=http://127.0.0.1:4318/`r`n"
Set-Content -LiteralPath $shortcutPath -Value $urlContent -Encoding UTF8

Write-Host "AUTOSTART_CONFIGURED: $runKey -> $valueName" -ForegroundColor Green
Write-Host "DESKTOP_SHORTCUT: $shortcutPath" -ForegroundColor Green
