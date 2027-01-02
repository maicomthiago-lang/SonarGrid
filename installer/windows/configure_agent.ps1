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
$StatusPath = Join-Path $DataDir "agent_status.json"
$UpdatingFromPath = Join-Path $DataDir "updating_from.json"
$UpdateCompletedPath = Join-Path $DataDir "update_completed.json"
$LogPath = Join-Path $DataDir "install.log"

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

function Write-InstallLog {
    param([string]$Message)
    $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    Add-Content -Path $LogPath -Value "[$ts] $Message" -Encoding UTF8 -ErrorAction SilentlyContinue
}

function Stop-AllSonarGridProcesses {
    try { & schtasks.exe /End /TN $TaskName 2>&1 | Out-Null } catch {}
    try { & schtasks.exe /End /TN $TrayTaskName 2>&1 | Out-Null } catch {}
    try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch {}
    try { Stop-ScheduledTask -TaskName $TrayTaskName -ErrorAction SilentlyContinue } catch {}
    try { Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue } catch {}

    # Encerra qualquer agente legado em Python e processos da bandeja (powershell/wscript)
    try {
        $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
            ($_.Name -match "^(python|pythonw|py|powershell|pwsh|wscript|cscript)(\.exe)?$") -and
            ($_.CommandLine -match "SonarGridAgent|sonargrid_tray|sonargrid-agent|SonarGrid Agent\\") -and
            ($_.ProcessId -ne $PID)
        }
        foreach ($p in $procs) {
            if ($p.CommandLine -notmatch "configure_agent\.ps1") {
                Write-InstallLog "Encerrando processo PID=$($p.ProcessId) ($($p.Name))."
                Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
            }
        }
    } catch {}
    $global:LASTEXITCODE = 0
}

if ($Action -eq "uninstall") {
    Write-InstallLog "Iniciando desinstalacao do SonarGrid Agent."
    Stop-AllSonarGridProcesses
    try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}
    try { Unregister-ScheduledTask -TaskName $TrayTaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}
    try { & schtasks.exe /Delete /F /TN $TaskName 2>&1 | Out-Null } catch {}
    try { & schtasks.exe /Delete /F /TN $TrayTaskName 2>&1 | Out-Null } catch {}
    try { Remove-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" -Name "SonarGridAgentTray" -ErrorAction SilentlyContinue } catch {}
    $global:LASTEXITCODE = 0
    Write-InstallLog "Desinstalacao concluida."
    exit 0
}

try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

$CleanInstallDir = $InstallDir.Trim().TrimEnd('\', '.')
$ExePath = Join-Path $CleanInstallDir "sonargrid-agent.exe"
$TrayPs1Path = Join-Path $CleanInstallDir "sonargrid_tray.ps1"
$TrayVbsPath = Join-Path $CleanInstallDir "sonargrid_tray.vbs"

# Captura versao anterior (se era um upgrade) para disparar o alerta "SonarGrid atualizado com sucesso!" na bandeja
$prevVersion = ""
if (Test-Path $UpdatingFromPath) {
    try {
        $uf = Get-Content -Path $UpdatingFromPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($uf.from_version) { $prevVersion = ([string]$uf.from_version).Trim() }
    } catch {}
}
if ((-not $prevVersion) -and (Test-Path $StatusPath)) {
    try {
        $stPrev = Get-Content -Path $StatusPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($stPrev.version) { $prevVersion = ([string]$stPrev.version).Trim() }
    } catch {}
}

$newVersion = ""
if (Test-Path $ExePath) {
    try {
        $fvi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($ExePath)
        if ($fvi.ProductVersion -and $fvi.ProductVersion -match '^\d+\.\d+\.\d+') {
            $vp = $fvi.ProductVersion.Split('.')
            $newVersion = "$($vp[0]).$($vp[1]).$($vp[2])"
        }
    } catch {}
}

$scanBool = $false
if ($ScanLocal -match "^(1|true|yes|sim)$") { $scanBool = $true }

$cleanServer = $ServerUrl.Trim().TrimEnd("/")
if ($cleanServer -match "^https?://sonargrid-agent-[a-z0-9-]+-[a-z0-9-]+\.vercel\.app$") {
    $cleanServer = "https://sonargrid-agent.vercel.app"
}
$cleanToken = $Token.Trim()
$cleanGroup = if ($Group) { $Group.Trim() } else { "Geral" }

function Test-AgentToken {
    param([string]$Url, [string]$TokenValue)
    if ((-not $Url) -or ($Url -match "seu-servidor\.sonargrid\.app") -or (-not $TokenValue)) {
        return "skipped"
    }
    try {
        $probeUrl = "$($Url.TrimEnd('/'))/api/agent/tasks/__probe__"
        Invoke-RestMethod -Uri $probeUrl -Headers @{ "X-Agent-Token" = $TokenValue } -TimeoutSec 8 -UseBasicParsing | Out-Null
        return "valid"
    } catch {
        $code = 0
        try {
            if ($_.Exception.Response -and $_.Exception.Response.StatusCode) {
                $code = [int]$_.Exception.Response.StatusCode
            }
        } catch {}
        if ($code -eq 401 -or $code -eq 403) {
            return "invalid"
        }
        return "unreachable"
    }
}

# Preserva valores existentes de config.json durante upgrades silenciosos (OTA ou instalacao por cima),
# mas substitui automaticamente se o token antigo for rejeitado pelo servidor (HTTP 401/403).
if (Test-Path $ConfigPath) {
    try {
        $prev = Get-Content -Path $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ((-not $cleanServer -or $cleanServer -match "seu-servidor\.sonargrid\.app") -and $prev.server_url) {
            $cleanServer = ([string]$prev.server_url).Trim().TrimEnd("/")
        }
        $prevTok = if ($prev.agent_token) { ([string]$prev.agent_token).Trim() } else { "" }
        $prevTokLooksValid = ($prevTok -and ($prevTok -ne "COLE_O_NOVO_TOKEN_AQUI") -and ($prevTok.Length -ge 24))
        if ($prevTokLooksValid) {
            if ($cleanToken -and ($cleanToken -ne $prevTok)) {
                $prevCheck = Test-AgentToken -Url $cleanServer -TokenValue $prevTok
                if ($prevCheck -eq "invalid") {
                    Write-InstallLog "AVISO: Token antigo de config.json foi rejeitado pelo servidor (HTTP 401/403). Usando o novo token fornecido pelo instalador."
                } else {
                    $cleanToken = $prevTok
                    Write-InstallLog "Token existente preservado de config.json (len=$($prevTok.Length), check=$prevCheck)."
                }
            } else {
                $cleanToken = $prevTok
                Write-InstallLog "Token existente preservado de config.json (len=$($prevTok.Length))."
            }
        } elseif ((-not $cleanToken) -and $prevTok) {
            $cleanToken = $prevTok
        }
        if (($cleanGroup -eq "Geral") -and $prev.group_name -and ([string]$prev.group_name -ne "Geral")) {
            $cleanGroup = ([string]$prev.group_name).Trim()
        }
        if ($null -ne $prev.scan_local -and (-not $PSBoundParameters.ContainsKey("ScanLocal") -or $UpdatingFromPath -and (Test-Path $UpdatingFromPath))) {
            $scanBool = [bool]$prev.scan_local
        }
    } catch {}
}

# Encerra processos antigos e remove agent.py legado
Stop-AllSonarGridProcesses
$LegacyPy = Join-Path $DataDir "agent.py"
if (Test-Path $LegacyPy) {
    try {
        Remove-Item -Force $LegacyPy -ErrorAction SilentlyContinue
        Write-InstallLog "Script legado $LegacyPy removido."
    } catch {}
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

# Se foi uma atualizacao de versao (ou disparada via OTA), grava update_completed.json para a bandeja avisar o usuario
if ($newVersion -and ((Test-Path $UpdatingFromPath) -or ($prevVersion -and ($prevVersion -ne $newVersion)))) {
    try {
        $compPayload = [ordered]@{
            from_version = $prevVersion
            version = $newVersion
            ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            notified = $false
        } | ConvertTo-Json -Depth 3
        [System.IO.File]::WriteAllText($UpdateCompletedPath, $compPayload, $utf8NoBom)
        Write-InstallLog "Upgrade concluido ($prevVersion -> $newVersion); notificacao agendada para a bandeja."
    } catch {}
}

# Limpa estado antigo de update pendente
foreach ($staleFile in @("update_ready.json", "apply_update.flag", "updating_from.json", "run_ota_update.cmd")) {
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
[System.IO.File]::WriteAllText($ConfigPath, $jsonText, $utf8NoBom)
Write-InstallLog "config.json gravado em $ConfigPath (server=$cleanServer, group=$cleanGroup, scan_local=$scanBool)."

# Permite que o icone da bandeja (usuario comum) leia status e grave apply_update.flag / update_completed.json
try {
    & icacls.exe $DataDir /grant "*S-1-5-32-545:(OI)(CI)M" /T /Q | Out-Null
    # config.json define o servidor obedecido pelo agente SYSTEM: usuario comum so pode ler
    & icacls.exe $ConfigPath /inheritance:r /grant:r "*S-1-5-18:F" "*S-1-5-32-544:F" "*S-1-5-32-545:R" /Q | Out-Null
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

# Registra Tarefa Agendada como SYSTEM com inicio no boot + watchdog a cada 5 minutos
$TaskRegistered = $false
try {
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

    $TrigWatchdog = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Minutes 5)
    Register-ScheduledTask -TaskName $TaskName -Action $TaskAction -Trigger @($TrigBoot, $TrigWatchdog) -Settings $TaskSettings -User "SYSTEM" -RunLevel Highest -Force | Out-Null
    $TaskRegistered = $true
    Write-InstallLog "Tarefa agendada $TaskName (boot + watchdog 5 min) registrada para $ExePath."
} catch {
    Write-InstallLog "AVISO: Tentativa 1 (boot + watchdog) falhou ($($_.Exception.Message)). Tentando apenas boot..."
}

if (-not $TaskRegistered) {
    try {
        $TaskAction = New-ScheduledTaskAction -Execute $ExePath -Argument "--config `"$ConfigPath`""
        $TrigBoot = New-ScheduledTaskTrigger -AtStartup
        $TaskSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)
        Register-ScheduledTask -TaskName $TaskName -Action $TaskAction -Trigger $TrigBoot -Settings $TaskSettings -User "SYSTEM" -RunLevel Highest -Force | Out-Null
        $TaskRegistered = $true
        Write-InstallLog "Tarefa agendada $TaskName (boot) registrada para $ExePath."
    } catch {
        Write-InstallLog "AVISO: Tentativa 2 (boot) falhou ($($_.Exception.Message)). Tentando fallback via schtasks.exe..."
    }
}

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

# Registra inicializacao automatica da bandeja (Run key com wscript.exe sem janela + Tarefa AtLogOn)
$WscriptExe = Join-Path $env:SystemRoot "System32\wscript.exe"
if (-not (Test-Path $WscriptExe)) { $WscriptExe = "wscript.exe" }

if (Test-Path $TrayVbsPath) {
    try {
        Set-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" -Name "SonarGridAgentTray" -Value "`"$WscriptExe`" `"$TrayVbsPath`"" -Force
    } catch {}
    try {
        $TrayAction = New-ScheduledTaskAction -Execute $WscriptExe -Argument "`"$TrayVbsPath`""
        $TrayTrigger = New-ScheduledTaskTrigger -AtLogOn
        $TrayPrincipal = New-ScheduledTaskPrincipal -GroupId "S-1-5-32-545" -RunLevel Limited
        $TraySettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)
        Register-ScheduledTask -TaskName $TrayTaskName -Action $TrayAction -Trigger $TrayTrigger -Principal $TrayPrincipal -Settings $TraySettings -Force | Out-Null
        Write-InstallLog "Icone da bandeja registrado para logon automatico ($TrayTaskName + Run)."
    } catch {
        Write-InstallLog "AVISO: Registro CIM da bandeja ignorado ($($_.Exception.Message)); chave Run ativa."
    }
}

# Inicia o agente SYSTEM imediatamente
if ($cleanServer -and $cleanServer -notmatch "seu-servidor\.sonargrid\.app" -and $cleanToken) {
    $finalTokCheck = Test-AgentToken -Url $cleanServer -TokenValue $cleanToken
    if ($finalTokCheck -eq "valid") {
        Write-InstallLog "OK: Token final validado com sucesso em $cleanServer."
    } elseif ($finalTokCheck -eq "invalid") {
        Write-InstallLog "ERRO: Token final REJEITADO pelo servidor (HTTP 401/403) em $cleanServer. O agente nao conseguira enviar heartbeat ate o token ser atualizado."
    } else {
        Write-InstallLog "AVISO: Nao foi possivel validar token final em $cleanServer (status=$finalTokCheck)."
    }
    if ($TaskRegistered) {
        try {
            Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop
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
    } else {
        Write-InstallLog "ERRO: Tarefa agendada $TaskName nao foi registrada; sonargrid-agent.exe nao foi iniciado."
    }
} else {
    Write-InstallLog "AVISO: sonargrid-agent.exe NAO iniciado (server_url='$cleanServer', token_len=$($cleanToken.Length)). Configure server_url e agent_token validos."
}

# Inicia o icone da bandeja IMEDIATAMENTE na sessao interativa do usuario logado (sem precisar reiniciar ou fazer logoff!)
if (Test-Path $TrayVbsPath) {
    $explorers = Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" -ErrorAction SilentlyContinue
    if ($explorers) {
        $interactiveUser = ""
        foreach ($exp in $explorers) {
            try {
                $owner = Invoke-CimMethod -InputObject $exp -MethodName GetOwner -ErrorAction Stop
                if ($owner -and $owner.User) {
                    $interactiveUser = if ($owner.Domain) { "$($owner.Domain)\$($owner.User)" } else { $owner.User }
                    break
                }
            } catch {}
        }
        if (-not $interactiveUser) {
            try {
                $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue
                if ($cs -and $cs.UserName) { $interactiveUser = [string]$cs.UserName }
            } catch {}
        }

        $launchedTray = $false
        if ($interactiveUser) {
            $tempTask = "SonarGridAgentTrayLaunch"
            try {
                $trVbsEscaped = "\`"$WscriptExe\`" \`"$TrayVbsPath\`""
                $createArgs = "/Create /F /TN `"$tempTask`" /SC ONCE /ST 00:00 /RU `"$interactiveUser`" /IT /RL LIMITED /TR `"$trVbsEscaped`""
                $pc = Start-Process -FilePath "schtasks.exe" -ArgumentList $createArgs -Wait -NoNewWindow -PassThru
                if ($pc.ExitCode -eq 0) {
                    Start-Process -FilePath "schtasks.exe" -ArgumentList "/Run /TN `"$tempTask`"" -Wait -NoNewWindow | Out-Null
                    Start-Sleep -Seconds 1
                    Start-Process -FilePath "schtasks.exe" -ArgumentList "/Delete /F /TN `"$tempTask`"" -Wait -NoNewWindow | Out-Null
                    $launchedTray = $true
                    Write-InstallLog "OK: Icone da bandeja iniciado na sessao interativa de $interactiveUser."
                }
            } catch {
                Write-InstallLog "AVISO: Falha ao lançar bandeja via /IT ($($_.Exception.Message))."
            }
        }
        if (-not $launchedTray) {
            # Caso configure_agent.ps1 esteja rodando diretamente no contexto do proprio usuario
            try {
                if ([Environment]::UserInteractive -and ($env:USERNAME -notmatch '\$$') -and ($env:USERNAME -ne "SYSTEM")) {
                    Start-Process -FilePath $WscriptExe -ArgumentList "`"$TrayVbsPath`""
                    Write-InstallLog "OK: Icone da bandeja iniciado diretamente."
                }
            } catch {}
        }
    }
}

$global:LASTEXITCODE = 0
exit 0
