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
    try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch {}
    try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}
    try { Stop-ScheduledTask -TaskName "SonarGridAgentTray" -ErrorAction SilentlyContinue } catch {}
    try { Unregister-ScheduledTask -TaskName "SonarGridAgentTray" -Confirm:$false -ErrorAction SilentlyContinue } catch {}
    try { Remove-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" -Name "SonarGridAgentTray" -ErrorAction SilentlyContinue } catch {}
    try { Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue } catch {}
    Write-InstallLog "Desinstalacao concluida."
    exit 0
}

try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

$CleanInstallDir = $InstallDir.Trim().TrimEnd('\').TrimEnd('.')
$scanBool = $false
if ($ScanLocal -match "^(1|true|yes|sim)$") { $scanBool = $true }

$cleanServer = $ServerUrl.Trim().TrimEnd("/")
if ($cleanServer -match "^https?://sonargrid-agent-[a-z0-9-]+-[a-z0-9-]+\.vercel\.app$") {
    $cleanServer = "https://sonargrid-agent.vercel.app"
}
$cleanToken = $Token.Trim()
$cleanGroup = if ($Group) { $Group.Trim() } else { "Geral" }

# Preserva valores existentes de config.json durante upgrades silenciosos (OTA) caso os defaults estejam vazios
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

# Permite que o icone da bandeja (usuario comum) leia status e grave apply_update.flag
try {
    & icacls.exe $DataDir /grant "*S-1-5-32-545:(OI)(CI)M" /T /Q | Out-Null
    $icaclsExit = $LASTEXITCODE
    $global:LASTEXITCODE = 0
    if ($icaclsExit -ne 0) {
        Write-InstallLog "AVISO: icacls retornou codigo $icaclsExit em $DataDir."
    }
} catch {
    Write-InstallLog "AVISO: Nao foi possivel ajustar permissoes em $DataDir ($($_.Exception.Message))."
}

# Testa conectividade com /api/health (nao aborta instalacao offline)
if ($cleanServer -and $cleanServer -notmatch "seu-servidor\.sonargrid\.app") {
    try {
        $health = Invoke-RestMethod -Uri "$cleanServer/api/health" -TimeoutSec 8 -UseBasicParsing
        Write-InstallLog "Health check OK em $cleanServer/api/health: $($health.status)"
    } catch {
        Write-InstallLog "AVISO: Nao foi possivel conectar em $cleanServer/api/health ($($_.Exception.Message))."
    }
}

# Encerra instancias antigas antes de recriar a tarefa
try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch {}
try { Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue } catch {}
try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}

# Registra Tarefa Agendada como SYSTEM (inicia no boot sem precisar de login)
$ExePath = Join-Path $CleanInstallDir "sonargrid-agent.exe"
$TaskRegistered = $false
try {
    $TaskAction = New-ScheduledTaskAction -Execute $ExePath -Argument "--config `"$ConfigPath`""
    $TaskTrigger = New-ScheduledTaskTrigger -AtStartup
    $TaskSettings = New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -StartWhenAvailable `
        -RestartCount 3 `
        -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $TaskName -Action $TaskAction -Trigger $TaskTrigger -Settings $TaskSettings -User "SYSTEM" -RunLevel Highest -Force | Out-Null
    $TaskRegistered = $true
    Write-InstallLog "Tarefa agendada $TaskName registrada para $ExePath."
} catch {
    Write-InstallLog "AVISO: Register-ScheduledTask falhou ($($_.Exception.Message)). Tentando fallback via schtasks.exe..."
    try {
        $trCmd = "`"$ExePath`" --config `"$ConfigPath`""
        & schtasks.exe /Create /F /TN $TaskName /SC ONSTART /RU "SYSTEM" /RL HIGHEST /TR $trCmd 2>&1 | Out-Null
        $schExit = $LASTEXITCODE
        $global:LASTEXITCODE = 0
        if ($schExit -eq 0) {
            $TaskRegistered = $true
            Write-InstallLog "Tarefa agendada $TaskName registrada via schtasks.exe para $ExePath."
        } else {
            Write-InstallLog "ERRO: schtasks.exe /Create retornou codigo $schExit."
        }
    } catch {
        Write-InstallLog "ERRO: Fallback schtasks.exe falhou ($($_.Exception.Message))."
    }
}

# Registra icone de bandeja (System Tray) para iniciar no logon e imediatamente na sessao interativa atual
$TrayPath = Join-Path $CleanInstallDir "sonargrid_tray.ps1"
if (Test-Path $TrayPath) {
    try {
        $RunKey = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run"
        if (-not (Test-Path $RunKey)) {
            New-Item -Path $RunKey -Force | Out-Null
        }
        $TrayCmd = "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$TrayPath`""
        New-ItemProperty -Path $RunKey -Name "SonarGridAgentTray" -Value $TrayCmd -PropertyType String -Force | Out-Null
        Write-InstallLog "Icone da bandeja registrado em HKLM Run (SonarGridAgentTray)."
    } catch {
        Write-InstallLog "AVISO: Nao foi possivel registrar icone da bandeja em HKLM Run ($($_.Exception.Message))."
    }
    try {
        $TrayAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$TrayPath`""
        $TrayTrigger = New-ScheduledTaskTrigger -AtLogOn
        $TrayPrincipal = New-ScheduledTaskPrincipal -GroupId "S-1-5-32-545" -RunLevel Limited
        $TraySettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
        Register-ScheduledTask -TaskName "SonarGridAgentTray" -Action $TrayAction -Trigger $TrayTrigger -Principal $TrayPrincipal -Settings $TraySettings -Force | Out-Null
        if (Get-Process -Name "explorer" -ErrorAction SilentlyContinue) {
            Start-ScheduledTask -TaskName "SonarGridAgentTray" -ErrorAction SilentlyContinue
        }
    } catch {}
}

# Inicia imediatamente se URL e token foram fornecidos
if ($cleanServer -and $cleanServer -notmatch "seu-servidor\.sonargrid\.app" -and $cleanToken) {
    if ($TaskRegistered) {
        try {
            Start-ScheduledTask -TaskName $TaskName
        } catch {
            Write-InstallLog "AVISO: Start-ScheduledTask falhou ($($_.Exception.Message)). Tentando schtasks /Run..."
            try {
                & schtasks.exe /Run /TN $TaskName 2>&1 | Out-Null
                $global:LASTEXITCODE = 0
            } catch {
                Write-InstallLog "AVISO: schtasks /Run falhou ($($_.Exception.Message))."
            }
        }
        Start-Sleep -Seconds 2
        $running = Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue
        if ($running) {
            Write-InstallLog "OK: sonargrid-agent.exe iniciado (PID $($running.Id -join ','))."
        } else {
            Write-InstallLog "AVISO: Tarefa iniciada, mas processo sonargrid-agent.exe nao permaneceu ativo. Verifique $ConfigPath."
        }
    } else {
        Write-InstallLog "ERRO: Tarefa $TaskName nao foi registrada; verifique as linhas acima em $LogPath."
    }
} else {
    Write-InstallLog "AVISO: SERVER_URL ou AGENT_TOKEN ausentes; edite $ConfigPath e inicie a tarefa $TaskName."
}

exit 0
