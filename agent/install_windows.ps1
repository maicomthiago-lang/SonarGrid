<#
.SYNOPSIS
  Instalador do SonarGrid Agent para Windows.
  Prioriza o pacote oficial SonarGridAgent.msi (autossuficiente, com OTA e icone de bandeja)
  e faz fallback seguro para Python real (ignorando o stub WindowsApps da Microsoft Store).
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install_windows.ps1 -ServerUrl "https://sonargrid-agent.vercel.app" -Token "sg_xxx" -Group "Geral" -ScanLocal
#>
param(
    [Parameter(Mandatory=$true)][string]$ServerUrl,
    [Parameter(Mandatory=$true)][string]$Token,
    [Alias("GroupName")][string]$Group = "Geral",
    [int]$Interval = 30,
    [switch]$ScanLocal
)

$ErrorActionPreference = "Stop"
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

$ServerUrl = $ServerUrl.Trim().TrimEnd("/")
if ($ServerUrl -match "^https?://sonargrid-agent-[a-z0-9-]+-[a-z0-9-]+\.vercel\.app$") {
    Write-Host "AVISO: URL de preview da Vercel detectada; normalizando para https://sonargrid-agent.vercel.app" -ForegroundColor Yellow
    $ServerUrl = "https://sonargrid-agent.vercel.app"
}

$InstallDir = Join-Path $env:ProgramData "SonarGridAgent"
$AgentPath = Join-Path $InstallDir "agent.py"
$ConfigPath = Join-Path $InstallDir "config.json"
$LogPath = Join-Path $InstallDir "install.log"
$TaskName = "SonarGridAgent"

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

function Write-InstallLog {
    param([string]$Message)
    $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    Add-Content -Path $LogPath -Value "[$ts] $Message" -Encoding UTF8 -ErrorAction SilentlyContinue
    Write-Host $Message
}

Write-InstallLog "[1/3] Testando comunicacao com $ServerUrl/api/health ..."
try {
    $health = Invoke-RestMethod -Uri "$ServerUrl/api/health" -TimeoutSec 12 -UseBasicParsing
    Write-InstallLog "Servidor acessivel! (status=$($health.status), db=$($health.database))"
} catch {
    Write-InstallLog "ERRO: Nao foi possivel conectar em $ServerUrl/api/health ($($_.Exception.Message))."
    throw
}

Write-InstallLog "[2/3] Preparando e instalando pacote oficial SonarGridAgent.msi ..."
try {
    try { Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue } catch {}
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        ($_.Name -match "^(python|pythonw|py|powershell|pwsh|wscript|cscript)(\.exe)?$") -and
        ($_.CommandLine -match "SonarGridAgent|sonargrid_tray") -and
        ($_.ProcessId -ne $PID)
    } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    if (Test-Path $AgentPath) { Remove-Item -Force $AgentPath -ErrorAction SilentlyContinue }
} catch {}

$MsiInstalled = $false
try {
    $MsiPath = Join-Path $env:TEMP "SonarGridAgent.msi"
    $MsiLog = Join-Path $InstallDir "msi_install.log"
    $ScanText = if ($ScanLocal) { "true" } else { "false" }
    Invoke-WebRequest -Uri "$ServerUrl/download/SonarGridAgent.msi" -OutFile $MsiPath -UseBasicParsing -TimeoutSec 120
    if ((Test-Path $MsiPath) -and ((Get-Item $MsiPath).Length -gt 100000)) {
        $msiArgs = "/i `"$MsiPath`" /qn /norestart REBOOT=ReallySuppress /L*V `"$MsiLog`" SERVER_URL=`"$ServerUrl`" AGENT_TOKEN=`"$Token`" GROUP_NAME=`"$Group`" SCAN_LOCAL=`"$ScanText`" INTERVAL_SECONDS=`"$Interval`""
        $proc = Start-Process -FilePath "msiexec.exe" -ArgumentList $msiArgs -Wait -PassThru
        if ($proc.ExitCode -eq 0 -or $proc.ExitCode -eq 3010) {
            $MsiInstalled = $true
            Write-InstallLog "OK: SonarGridAgent.msi instalado com sucesso (codigo $($proc.ExitCode))."
        } else {
            Write-InstallLog "AVISO: msiexec retornou codigo $($proc.ExitCode) (log em $MsiLog). Tentando fallback Python..."
        }
    }
} catch {
    Write-InstallLog "AVISO: Nao foi possivel instalar via MSI ($($_.Exception.Message)). Tentando fallback Python..."
}

if ($MsiInstalled) {
    Start-Sleep -Seconds 2
    $running = Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue
    if ($running) {
        Write-InstallLog "[3/3] Agente ativo em segundo plano (PID $($running.Id -join ',')). Concluido!"
    } else {
        try { & schtasks.exe /Run /TN $TaskName 2>&1 | Out-Null } catch {}
        Start-Sleep -Seconds 2
        $running = Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue
        if ($running) {
            Write-InstallLog "[3/3] Agente iniciado via Tarefa Agendada (PID $($running.Id -join ',')). Concluido!"
        } else {
            Write-InstallLog "AVISO: MSI instalado, mas processo ainda nao apareceu. Verifique $InstallDir\agent.log."
        }
    }
    exit 0
}

# Fallback: procura um Python real acessivel pela conta SYSTEM (ignora stub WindowsApps da Microsoft Store)
Write-InstallLog "[3/3] Verificando Python real para fallback..."
$PythonExe = $null
$Candidates = @()
foreach ($cmdName in @("python", "py")) {
    $cmds = Get-Command $cmdName -All -ErrorAction SilentlyContinue
    foreach ($c in $cmds) {
        if ($c.Source -and ($c.Source -notmatch "\\WindowsApps\\")) {
            $Candidates += $c.Source
        }
    }
}
$Candidates += @(
    "C:\Python312\python.exe",
    "C:\Python311\python.exe",
    "C:\Program Files\Python312\python.exe",
    "C:\Program Files\Python311\python.exe"
)
foreach ($cand in ($Candidates | Select-Object -Unique)) {
    if (Test-Path $cand) {
        try {
            $verOut = & $cand -c "import sys; print(sys.version_info[0])" 2>$null
            if ($LASTEXITCODE -eq 0 -and "$verOut".Trim() -eq "3") {
                $PythonExe = $cand
                break
            }
        } catch {}
    }
}

if (-not $PythonExe) {
    throw "Falha ao instalar o MSI (requer PowerShell como Administrador) e nenhum Python 3 global foi encontrado."
}

Write-InstallLog "Python validado: $PythonExe. Baixando agent.py..."
Invoke-WebRequest -Uri "$ServerUrl/download/agent.py" -OutFile $AgentPath -UseBasicParsing

$cfg = [ordered]@{
    server_url = $ServerUrl
    agent_token = $Token
    group_name = $Group
    interval = $(if ($Interval -ge 5) { $Interval } else { 30 })
    inventory_interval = 600
    scan_local = [bool]$ScanLocal
    scan_interval = 900
    allow_remote = $false
}
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($ConfigPath, ($cfg | ConvertTo-Json -Depth 3), $utf8NoBom)

try { & $PythonExe -m pip install --quiet psutil 2>$null } catch {}

$TaskArgs = "`"$AgentPath`" --config `"$ConfigPath`""
try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch {}
try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}

try {
    $Action = New-ScheduledTaskAction -Execute $PythonExe -Argument $TaskArgs
    $Trigger = New-ScheduledTaskTrigger -AtStartup
    $Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -User "SYSTEM" -RunLevel Highest -Force | Out-Null
    Start-ScheduledTask -TaskName $TaskName
} catch {
    & schtasks.exe /Create /F /TN $TaskName /SC ONSTART /RU "SYSTEM" /RL HIGHEST /TR "`"$PythonExe`" $TaskArgs" | Out-Null
    & schtasks.exe /Run /TN $TaskName | Out-Null
}

Write-InstallLog "OK: Agente SonarGrid instalado via Python e iniciado! Log: $InstallDir\agent.log"
