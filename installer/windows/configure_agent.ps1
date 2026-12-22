param(
    [Parameter(Mandatory=$true)][ValidateSet("install", "uninstall")][string]$Action,
    [string]$InstallDir = "C:\Program Files\SonarGrid Agent",
    [string]$ServerUrl = "",
    [string]$Token = "",
    [string]$Group = "Geral",
    [string]$ScanLocal = "false",
    [int]$Interval = 30
)

$ErrorActionPreference = "Stop"
$TaskName = "SonarGridAgent"
$DataDir = Join-Path $env:ProgramData "SonarGridAgent"
$ConfigPath = Join-Path $DataDir "config.json"

if ($Action -eq "uninstall") {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    exit 0
}

# Cria diretorio de dados e grava config.json
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

$scanBool = $false
if ($ScanLocal -match "^(1|true|yes|sim)$") { $scanBool = $true }

$cleanServer = $ServerUrl.Trim().TrimEnd("/")
$cfg = [ordered]@{
    server_url = $cleanServer
    agent_token = $Token.Trim()
    group_name = $(if ($Group) { $Group.Trim() } else { "Geral" })
    interval = $(if ($Interval -ge 5) { $Interval } else { 30 })
    inventory_interval = 600
    scan_local = $scanBool
    scan_interval = 900
    allow_remote = $false
}

$cfg | ConvertTo-Json -Depth 3 | Set-Content -Path $ConfigPath -Encoding UTF8

# Registra Tarefa Agendada como SYSTEM (inicia no boot sem precisar de login)
$ExePath = Join-Path $InstallDir "sonargrid-agent.exe"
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

# Inicia somente se a URL e token ja foram fornecidos (deploy silencioso)
if ($cleanServer -and $cleanServer -notmatch "seu-servidor\.sonargrid\.app" -and $Token.Trim()) {
    Start-ScheduledTask -TaskName $TaskName
}
