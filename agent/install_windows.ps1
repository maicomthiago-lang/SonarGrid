<#
.SYNOPSIS
  Instalador do SonarGrid Agent para Windows (Tarefa Agendada na inicialização).
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install_windows.ps1 -ServerUrl "http://192.168.1.10:8000" -Token "lw_xxx" -Group "Lab-01"
#>
param(
    [Parameter(Mandatory=$true)][string]$ServerUrl,
    [Parameter(Mandatory=$true)][string]$Token,
    [string]$Group = "Laboratório",
    [int]$Interval = 10
)

$ErrorActionPreference = "Stop"
$ServerUrl = $ServerUrl.TrimEnd("/")
$InstallDir = "C:\ProgramData\SonarGridAgent"
$AgentPath = Join-Path $InstallDir "agent.py"
$TaskName = "SonarGridAgent"

Write-Host "[1/4] Verificando Python..." -ForegroundColor Cyan
$PythonCmd = Get-Command python -ErrorAction SilentlyContinue
if (-not $PythonCmd) {
    $PythonCmd = Get-Command py -ErrorAction SilentlyContinue
}
if (-not $PythonCmd) {
    throw "Python 3 não encontrado. Instale Python 3 (ou use: winget install Python.Python.3.12) e execute novamente."
}
$PythonExe = $PythonCmd.Source

Write-Host "[2/4] Baixando agente para $InstallDir..." -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
Invoke-WebRequest -Uri "$ServerUrl/download/agent.py" -OutFile $AgentPath -UseBasicParsing

# Tenta instalar psutil (opcional)
try {
    & $PythonExe -m pip install --quiet psutil 2>$null
} catch {}

Write-Host "[3/4] Registrando Tarefa Agendada ($TaskName)..." -ForegroundColor Cyan
$Args = "`"$AgentPath`" --server `"$ServerUrl`" --token `"$Token`" --group `"$Group`" --interval $Interval"
$Action = New-ScheduledTaskAction -Execute $PythonExe -Argument $Args
$Trigger = New-ScheduledTaskTrigger -AtStartup
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -User "SYSTEM" -RunLevel Highest | Out-Null

Write-Host "[4/4] Iniciando agente..." -ForegroundColor Cyan
Start-ScheduledTask -TaskName $TaskName

Write-Host "SonarGrid Agent instalado e iniciado com sucesso!" -ForegroundColor Green
