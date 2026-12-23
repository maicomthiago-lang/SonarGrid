param(
    [Parameter(Mandatory=$true)][ValidateSet("install", "uninstall")][string]$Action,
    [string]$InstallDir = "C:\Program Files\SonarGrid Agent",
    [string]$ServerUrl = "",
    [string]$Token = "",
    [Alias("GroupName")][string]$Group = "Geral",
    [string]$ScanLocal = "false",
    [int]$Interval = 30
)

$ErrorActionPreference = "Stop"
$TaskName = "SonarGridAgent"
$DataDir = Join-Path $env:ProgramData "SonarGridAgent"
$ConfigPath = Join-Path $DataDir "config.json"
$LogPath = Join-Path $DataDir "install.log"

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

function Write-InstallLog {
    param([string]$Message)
    $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    Add-Content -Path $LogPath -Value "[$ts] $Message" -Encoding UTF8 -ErrorAction SilentlyContinue
}

if ($Action -eq "uninstall") {
    Write-InstallLog "Iniciando desinstalacao do SonarGrid Agent."
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Write-InstallLog "Desinstalacao concluida."
    exit 0
}

$CleanInstallDir = $InstallDir.Trim().TrimEnd('\').TrimEnd('.')
$scanBool = $false
if ($ScanLocal -match "^(1|true|yes|sim)$") { $scanBool = $true }

$cleanServer = $ServerUrl.Trim().TrimEnd("/")
$cleanToken = $Token.Trim()
$cleanGroup = if ($Group) { $Group.Trim() } else { "Geral" }

$cfg = [ordered]@{
    server_url = $cleanServer
    agent_token = $cleanToken
    group_name = $cleanGroup
    interval = $(if ($Interval -ge 5) { $Interval } else { 30 })
    inventory_interval = 600
    scan_local = $scanBool
    scan_interval = 900
    allow_remote = $false
}

# Grava config.json em UTF-8 SEM BOM
$jsonText = $cfg | ConvertTo-Json -Depth 3
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($ConfigPath, $jsonText, $utf8NoBom)
Write-InstallLog "config.json gravado em $ConfigPath (server=$cleanServer, group=$cleanGroup, scan_local=$scanBool)."

# Testa conectividade com /api/health (nao aborta instalacao offline)
if ($cleanServer -and $cleanServer -notmatch "seu-servidor\.sonargrid\.app") {
    try {
        $health = Invoke-RestMethod -Uri "$cleanServer/api/health" -TimeoutSec 8 -UseBasicParsing
        Write-InstallLog "Health check OK em $cleanServer/api/health: $($health.status)"
    } catch {
        Write-InstallLog "AVISO: Nao foi possivel conectar em $cleanServer/api/health ($($_.Exception.Message))."
    }
}

# Registra Tarefa Agendada como SYSTEM (inicia no boot sem precisar de login)
$ExePath = Join-Path $CleanInstallDir "sonargrid-agent.exe"
$TaskAction = New-ScheduledTaskAction -Execute $ExePath -Argument "--config `"$ConfigPath`""
$TaskTrigger = New-ScheduledTaskTrigger -AtStartup
$TaskSettings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1)

Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName $TaskName -Action $TaskAction -Trigger $TaskTrigger -Settings $TaskSettings -User "SYSTEM" -RunLevel Highest | Out-Null
Write-InstallLog "Tarefa agendada $TaskName registrada para $ExePath."

# Inicia imediatamente se URL e token foram fornecidos
if ($cleanServer -and $cleanServer -notmatch "seu-servidor\.sonargrid\.app" -and $cleanToken) {
    Start-ScheduledTask -TaskName $TaskName
    Start-Sleep -Seconds 2
    $running = Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue
    if ($running) {
        Write-InstallLog "OK: sonargrid-agent.exe iniciado (PID $($running.Id -join ','))."
    } else {
        Write-InstallLog "AVISO: Tarefa iniciada, mas processo sonargrid-agent.exe nao permaneceu ativo. Verifique $ConfigPath."
    }
} else {
    Write-InstallLog "AVISO: SERVER_URL ou AGENT_TOKEN ausentes; edite $ConfigPath e inicie a tarefa $TaskName."
}
