<#
.SYNOPSIS
  Instalador do SonarGrid Agent para Windows (Tarefa Agendada na inicializacao).
  Caso Python nao esteja instalado, faz fallback automatico para o instalador MSI oficial.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install_windows.ps1 -ServerUrl "http://192.168.1.9:8000" -Token "sg_xxx" -Group "Matriz" -ScanLocal
#>
param(
    [Parameter(Mandatory=$true)][string]$ServerUrl,
    [Parameter(Mandatory=$true)][string]$Token,
    [Alias("GroupName")][string]$Group = "Geral",
    [int]$Interval = 30,
    [switch]$ScanLocal
)

$ErrorActionPreference = "Stop"
$ServerUrl = $ServerUrl.Trim().TrimEnd("/")
$InstallDir = "C:\ProgramData\SonarGridAgent"
$AgentPath = Join-Path $InstallDir "agent.py"
$LogPath = Join-Path $InstallDir "install.log"
$TaskName = "SonarGridAgent"

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

function Write-InstallLog {
    param([string]$Message)
    $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    Add-Content -Path $LogPath -Value "[$ts] $Message" -Encoding UTF8 -ErrorAction SilentlyContinue
    Write-Host $Message
}

Write-InstallLog "[1/4] Testando comunicacao com $ServerUrl/api/health ..."
try {
    $null = Invoke-RestMethod -Uri "$ServerUrl/api/health" -TimeoutSec 10 -UseBasicParsing
    Write-InstallLog "Servidor acessivel!"
} catch {
    Write-InstallLog "ERRO: Nao foi possivel conectar em $ServerUrl/api/health ($($_.Exception.Message)). Verifique se o servidor esta em --host 0.0.0.0 e a porta liberada no firewall."
    throw
}

Write-InstallLog "[2/4] Verificando Python..."
$PythonCmd = Get-Command python -ErrorAction SilentlyContinue
if (-not $PythonCmd) {
    $PythonCmd = Get-Command py -ErrorAction SilentlyContinue
}

if (-not $PythonCmd) {
    Write-InstallLog "Python nao encontrado. Tentando instalar via SonarGridAgent.msi ..."
    $MsiPath = Join-Path $env:TEMP "SonarGridAgent.msi"
    $ScanText = if ($ScanLocal) { "true" } else { "false" }
    Invoke-WebRequest -Uri "$ServerUrl/download/SonarGridAgent.msi" -OutFile $MsiPath -UseBasicParsing
    $msiArgs = "/i `"$MsiPath`" /qn SERVER_URL=`"$ServerUrl`" AGENT_TOKEN=`"$Token`" GROUP_NAME=`"$Group`" SCAN_LOCAL=`"$ScanText`" INTERVAL_SECONDS=`"$Interval`""
    $proc = Start-Process -FilePath "msiexec.exe" -ArgumentList $msiArgs -Wait -PassThru
    if ($proc.ExitCode -ne 0) {
        throw "Falha na instalacao do MSI (exit code $($proc.ExitCode))."
    }
    Write-InstallLog "OK: SonarGrid Agent instalado via MSI."
    exit 0
}

$PythonExe = $PythonCmd.Source
Write-InstallLog "Python encontrado: $PythonExe"

Write-InstallLog "[3/4] Baixando agente para $InstallDir ..."
Invoke-WebRequest -Uri "$ServerUrl/download/agent.py" -OutFile $AgentPath -UseBasicParsing

# Tenta instalar psutil (opcional)
try {
    & $PythonExe -m pip install --quiet psutil 2>$null
} catch {}

Write-InstallLog "[4/4] Registrando e iniciando Tarefa Agendada ($TaskName) ..."
$ScanFlag = if ($ScanLocal) { " --scan-local" } else { "" }
$TaskArgs = "`"$AgentPath`" --server `"$ServerUrl`" --token `"$Token`" --group `"$Group`" --interval $Interval$ScanFlag"
$Action = New-ScheduledTaskAction -Execute $PythonExe -Argument $TaskArgs
$Trigger = New-ScheduledTaskTrigger -AtStartup
$Settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1)

Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -User "SYSTEM" -RunLevel Highest | Out-Null
Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 2

Write-InstallLog "OK: Agente SonarGrid instalado e iniciado! Log: $LogPath"
