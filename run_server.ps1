param(
    [string]$BindHost = "0.0.0.0",
    [int]$Port = 8000,
    [string]$Token = ""
)

$ErrorActionPreference = "Stop"
$ServerDir = Join-Path $PSScriptRoot "server"

if ($Token) {
    $env:SONARGRID_AGENT_TOKEN = $Token
}

$PythonCmd = Get-Command py -ErrorAction SilentlyContinue
if ($PythonCmd) {
    Write-Host "Iniciando SonarGrid em http://${BindHost}:${Port} (via py -3.14 / py)..." -ForegroundColor Cyan
    Push-Location $ServerDir
    try {
        & py -3.14 -m uvicorn main:app --host $BindHost --port $Port --reload
        if ($LASTEXITCODE -ne 0) {
            & py -m uvicorn main:app --host $BindHost --port $Port --reload
        }
    } finally {
        Pop-Location
    }
} else {
    Write-Host "Iniciando SonarGrid em http://${BindHost}:${Port} (via python)..." -ForegroundColor Cyan
    Push-Location $ServerDir
    try {
        & python -m uvicorn main:app --host $BindHost --port $Port --reload
    } finally {
        Pop-Location
    }
}
