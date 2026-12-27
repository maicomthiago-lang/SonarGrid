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
$TrayTaskName = "SonarGridAgentTray"
$DataDir = Join-Path $env:ProgramData "SonarGridAgent"
$ConfigPath = Join-Path $DataDir "config.json"
$LogPath = Join-Path $DataDir "install.log"

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

function Write-InstallLog {
    param([string]$Message)
    $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    Add-Content -Path $LogPath -Value "[$ts] $Message" -Encoding UTF8 -ErrorAction SilentlyContinue
}

function Stop-AllSonarGridProcesses {
    try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch {}
    try { Stop-ScheduledTask -TaskName $TrayTaskName -ErrorAction SilentlyContinue } catch {}
    try { Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue } catch {}

    # Encerra qualquer agente legado em Python (ex: v2.2.1 rodando C:\ProgramData\SonarGridAgent\agent.py) e bandejas antigas
    try {
        $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
            ($_.Name -match "^(python|pythonw|py|powershell|pwsh)(\.exe)?$") -and
            ($_.CommandLine -match "SonarGridAgent|sonargrid_tray\.ps1|sonargrid-agent|SonarGrid Agent\\") -and
            ($_.ProcessId -ne $PID)
        }
        foreach ($p in $procs) {
            if ($p.CommandLine -notmatch "configure_agent\.ps1") {
                Write-InstallLog "Encerrando processo legado PID=$($p.ProcessId) ($($p.Name))."
                Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
            }
        }
    } catch {}
}

if ($Action -eq "uninstall") {
    Write-InstallLog "Iniciando desinstalacao do SonarGrid Agent."
    Stop-AllSonarGridProcesses
    try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}
    try { Unregister-ScheduledTask -TaskName $TrayTaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}
    try { Remove-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" -Name "SonarGridAgentTray" -ErrorAction SilentlyContinue } catch {}
    Write-InstallLog "Desinstalacao concluida."
    exit 0
}

try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

$CleanInstallDir = $InstallDir.Trim().TrimEnd('\', '.')
$scanBool = $false
if ($ScanLocal -match "^(1|true|yes|sim)$") { $scanBool = $true }

$cleanServer = $ServerUrl.Trim().TrimEnd("/")
if ($cleanServer -match "^https?://sonargrid-agent-[a-z0-9-]+-[a-z0-9-]+\.vercel\.app$") {
    $cleanServer = "https://sonargrid-agent.vercel.app"
}
$cleanToken = $Token.Trim()
$cleanGroup = if ($Group) { $Group.Trim() } else { "Geral" }

# Preserva valores existentes de config.json durante upgrades silenciosos (OTA)
if (Test-Path $ConfigPath) {
    try {
        $prev = Get-Content -Path $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ((-not $cleanServer -or $cleanServer -match "seu-servidor\.sonargrid\.app") -and $prev.server_url) {
            $cleanServer = ([string]$prev.server_url).Trim().TrimEnd("/")
        }
        if ((-not $cleanToken) -and $prev.agent_token) {
            $cleanToken = ([string]$prev.agent_token).Trim()
        }
        if (($cleanGroup -eq "Geral") -and $prev.group_name -and ([string]$prev.group_name -ne "Geral")) {
            $cleanGroup = ([string]$prev.group_name).Trim()
        }
    } catch {}
}

# Encerra processos antigos e remove agent.py legado (v2.x) para nunca mais sobrescrever a versao nova
Stop-AllSonarGridProcesses
$LegacyPy = Join-Path $DataDir "agent.py"
if (Test-Path $LegacyPy) {
    try {
        Remove-Item -Force $LegacyPy -ErrorAction SilentlyContinue
        Write-InstallLog "Script legado $LegacyPy removido."
    } catch {}
}

# Limpa estado antigo de update pendente
foreach ($staleFile in @("update_ready.json", "apply_update.flag")) {
    $sp = Join-Path $DataDir $staleFile
    if (Test-Path $sp) {
        try { Remove-Item -Force $sp -ErrorAction SilentlyContinue } catch {}
    }
}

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

$jsonText = $cfg | ConvertTo-Json -Depth 3
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($ConfigPath, $jsonText, $utf8NoBom)
Write-InstallLog "config.json gravado em $ConfigPath (server=$cleanServer, group=$cleanGroup, scan_local=$scanBool)."

# Permite que o icone da bandeja (usuario comum) leia status e grave apply_update.flag
try {
    & icacls.exe $DataDir /grant "*S-1-5-32-545:(OI)(CI)M" /T /Q | Out-Null
    $global:LASTEXITCODE = 0
} catch {}

if ($cleanServer -and $cleanServer -notmatch "seu-servidor\.sonargrid\.app") {
    try {
        $health = Invoke-RestMethod -Uri "$cleanServer/api/health" -TimeoutSec 8 -UseBasicParsing
        Write-InstallLog "Health check OK em $cleanServer/api/health: $($health.status)"
    } catch {
        Write-InstallLog "AVISO: Nao foi possivel conectar em $cleanServer/api/health ($($_.Exception.Message))."
    }
}

try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}

# Registra Tarefa Agendada como SYSTEM com inicio no boot + watchdog a cada 5 minutos (revive automaticamente se parar)
$ExePath = Join-Path $CleanInstallDir "sonargrid-agent.exe"
$TaskRegistered = $false
$TaskAction = New-ScheduledTaskAction -Execute $ExePath -Argument "--config `"$ConfigPath`""
$TrigBoot = New-ScheduledTaskTrigger -AtStartup
$TaskSettings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 5 `
    -RestartInterval (New-TimeSpan -Minutes 1)

# Tentativa 1: Boot + Watchdog a cada 5 min sem RepetitionDuration (evita "Parâmetro incorreto" no Windows)
try {
    $TrigWatchdog = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Minutes 5)
    Register-ScheduledTask -TaskName $TaskName -Action $TaskAction -Trigger @($TrigBoot, $TrigWatchdog) -Settings $TaskSettings -User "SYSTEM" -RunLevel Highest -Force | Out-Null
    $TaskRegistered = $true
    Write-InstallLog "Tarefa agendada $TaskName (boot + watchdog 5 min) registrada para $ExePath."
} catch {
    Write-InstallLog "AVISO: Tentativa 1 (boot + watchdog) falhou ($($_.Exception.Message)). Tentando apenas boot..."
}

# Tentativa 2: Apenas AtStartup
if (-not $TaskRegistered) {
    try {
        Register-ScheduledTask -TaskName $TaskName -Action $TaskAction -Trigger $TrigBoot -Settings $TaskSettings -User "SYSTEM" -RunLevel Highest -Force | Out-Null
        $TaskRegistered = $true
        Write-InstallLog "Tarefa agendada $TaskName (boot) registrada para $ExePath."
    } catch {
        Write-InstallLog "AVISO: Tentativa 2 (boot) falhou ($($_.Exception.Message)). Tentando fallback via schtasks.exe..."
    }
}

# Tentativa 3: schtasks.exe com aspas escapadas corretamente para caminhos com espacos ("C:\Program Files\SonarGrid Agent")
if (-not $TaskRegistered) {
    try {
        $trEscaped = "\`"$ExePath\`" --config \`"$ConfigPath\`""
        $schArgs = "/Create /F /TN `"$TaskName`" /SC MINUTE /MO 5 /RU SYSTEM /RL HIGHEST /TR `"$trEscaped`""
        $p = Start-Process -FilePath "schtasks.exe" -ArgumentList $schArgs -Wait -NoNewWindow -PassThru
        if ($p.ExitCode -eq 0) {
            $TaskRegistered = $true
            Write-InstallLog "Tarefa agendada $TaskName (watchdog 5 min) registrada via schtasks.exe para $ExePath."
        } else {
            Write-InstallLog "ERRO: schtasks.exe /Create retornou codigo $($p.ExitCode)."
        }
    } catch {
        Write-InstallLog "ERRO: Fallback schtasks.exe falhou ($($_.Exception.Message))."
    }
}

# Registra e inicia icone de bandeja (System Tray) via Agendador de Tarefas oficial
try { Remove-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" -Name "SonarGridAgentTray" -ErrorAction SilentlyContinue } catch {}
$TrayPath = Join-Path $CleanInstallDir "sonargrid_tray.ps1"
if (Test-Path $TrayPath) {
    try {
        $TrayAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -NonInteractive -WindowStyle Hidden -File `"$TrayPath`""
        $TrayTrigger = New-ScheduledTaskTrigger -AtLogOn
        $TrayPrincipal = New-ScheduledTaskPrincipal -GroupId "S-1-5-32-545" -RunLevel Limited
        $TraySettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)
        Register-ScheduledTask -TaskName $TrayTaskName -Action $TrayAction -Trigger $TrayTrigger -Principal $TrayPrincipal -Settings $TraySettings -Force | Out-Null
        Write-InstallLog "Icone da bandeja registrado via Agendador de Tarefas ($TrayTaskName)."
    } catch {
        Write-InstallLog "AVISO: Nao foi possivel registrar tarefa $TrayTaskName ($($_.Exception.Message))."
    }
}

# Inicia o agente imediatamente e depois a bandeja
if ($cleanServer -and $cleanServer -notmatch "seu-servidor\.sonargrid\.app" -and $cleanToken) {
    if ($TaskRegistered) {
        try {
            Start-ScheduledTask -TaskName $TaskName
        } catch {
            try {
                & schtasks.exe /Run /TN $TaskName 2>&1 | Out-Null
                $global:LASTEXITCODE = 0
            } catch {}
        }
        Start-Sleep -Seconds 2
        $running = Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue
        if ($running) {
            Write-InstallLog "OK: sonargrid-agent.exe iniciado (PID $($running.Id -join ','))."
        } else {
            Write-InstallLog "AVISO: Tarefa iniciada, mas processo sonargrid-agent.exe nao apareceu em 2s."
        }
    }
}

if ((Test-Path $TrayPath) -and (Get-Process -Name "explorer" -ErrorAction SilentlyContinue)) {
    try {
        Start-ScheduledTask -TaskName $TrayTaskName -ErrorAction Stop
    } catch {
        try {
            & schtasks.exe /Run /TN $TrayTaskName 2>&1 | Out-Null
            $global:LASTEXITCODE = 0
        } catch {}
    }
}

exit 0
