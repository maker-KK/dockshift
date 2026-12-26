param(
    [int]$Port = 4747,
    [switch]$Demo
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$url = "http://127.0.0.1:$Port"

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Write-Error "Node.js 20+ is required to run DockShift. Install from https://nodejs.org/"
    exit 1
}

$argsList = @((Join-Path $root 'server.mjs'), '--port', "$Port")
if ($Demo) { $argsList += '--demo' }

Write-Host "Starting DockShift on $url ..." -ForegroundColor Cyan
$proc = Start-Process -FilePath $node.Source -ArgumentList $argsList -WorkingDirectory $root -PassThru -NoNewWindow

for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 200
    try {
        $resp = Invoke-RestMethod -Uri "$url/api/health" -TimeoutSec 1 -ErrorAction Stop
        if ($resp.status -eq 'ok') {
            Start-Process $url
            break
        }
    } catch {}
}

Wait-Process -Id $proc.Id
