param(
  [ValidateSet('workbench', 'desktop', 'island')]
  [string]$Mode = 'desktop',
  [int]$Port = 4318
)

$ErrorActionPreference = 'Stop'
$baseUrl = "http://127.0.0.1:$Port"
$routeMap = @{
  workbench = "$baseUrl/"
  desktop   = "$baseUrl/desktop.html"
  island    = "$baseUrl/island.html"
}
$targetUrl = $routeMap[$Mode]

# Ensure SymHub server is reachable; if not, start it minimized in background
$healthy = $false
try {
  $resp = Invoke-WebRequest -Uri "$baseUrl/api/health" -TimeoutSec 2 -UseBasicParsing
  if ($resp.StatusCode -eq 200) { $healthy = $true }
} catch {}

if (-not $healthy) {
  $rootDir = Split-Path -Parent $PSScriptRoot
  Write-Host "Starting SymHub Workbench Hub..." -ForegroundColor Cyan
  Start-Process -FilePath "node" -ArgumentList "server/index.mjs" -WorkingDirectory $rootDir -WindowStyle Minimized
  Start-Sleep -Seconds 2
}

$edgeCandidates = @(
  "$env:ProgramFiles (x86)\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "$env:LocalAppData\Google\Chrome\Application\chrome.exe"
)
$browser = $edgeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1

if ($browser) {
  $sizeArg = switch ($Mode) {
    'island'    { '--window-size=680,360' }
    'desktop'   { '--window-size=1280,820' }
    'workbench' { '--window-size=1400,900' }
  }
  Write-Host "Launching $Mode overlay via $browser -> $targetUrl" -ForegroundColor Green
  Start-Process -FilePath $browser -ArgumentList @("--app=$targetUrl", $sizeArg)
} else {
  Start-Process $targetUrl
}
