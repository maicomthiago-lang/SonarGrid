<#
.SYNOPSIS
  Icone de bandeja (System Tray) do SonarGrid Agent no Windows.
  - Carrega sonargrid.ico em memoria (nunca trava o arquivo em disco durante upgrades MSI).
  - Exibe alerta na bandeja assim que uma nova versao e detectada.
  - Ao clicar no alerta ou em "Atualizar agora", dispara a atualizacao 100% silenciosa via agente SYSTEM (sem UAC e sem reiniciar).
  - Ao concluir a atualizacao, dispara notificacao na bandeja confirmando "SonarGrid atualizado com sucesso!".
#>
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\SonarGridAgentTray", [ref]$createdNew)
if (-not $createdNew) {
    exit 0
}

$DataDir = Join-Path $env:ProgramData "SonarGridAgent"
$ConfigPath = Join-Path $DataDir "config.json"
$UpdateReadyPath = Join-Path $DataDir "update_ready.json"
$ApplyFlagPath = Join-Path $DataDir "apply_update.flag"
$UpdatingFromPath = Join-Path $DataDir "updating_from.json"
$UpdateCompletedPath = Join-Path $DataDir "update_completed.json"
$StatusPath = Join-Path $DataDir "agent_status.json"
$LogPath = Join-Path $DataDir "agent.log"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$IconPath = Join-Path $ScriptDir "sonargrid.ico"
$ExePath = Join-Path $ScriptDir "sonargrid-agent.exe"

$notify = New-Object System.Windows.Forms.NotifyIcon
if (Test-Path $IconPath) {
    try {
        # Carrega em MemoryStream para NAO bloquear sonargrid.ico em disco durante upgrade do MSI
        $iconBytes = [System.IO.File]::ReadAllBytes($IconPath)
        $ms = New-Object System.IO.MemoryStream(,$iconBytes)
        $notify.Icon = New-Object System.Drawing.Icon($ms)
    } catch {
        $notify.Icon = [System.Drawing.SystemIcons]::Information
    }
} else {
    $notify.Icon = [System.Drawing.SystemIcons]::Information
}
$notify.Text = "SonarGrid Agent"
$notify.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$itemStatus = New-Object System.Windows.Forms.ToolStripMenuItem("SonarGrid Agent - Verificando...")
$itemStatus.Enabled = $false
[void]$menu.Items.Add($itemStatus)

$itemUpdate = New-Object System.Windows.Forms.ToolStripMenuItem("Verificando atualizacoes...")
$itemUpdate.Enabled = $false
$itemUpdate.Font = New-Object System.Drawing.Font($itemUpdate.Font, [System.Drawing.FontStyle]::Bold)
[void]$menu.Items.Add($itemUpdate)

[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$itemCheckNow = New-Object System.Windows.Forms.ToolStripMenuItem("Verificar atualizacao agora")
[void]$menu.Items.Add($itemCheckNow)

$itemOpen = New-Object System.Windows.Forms.ToolStripMenuItem("Abrir painel SonarGrid")
[void]$menu.Items.Add($itemOpen)

$itemLog = New-Object System.Windows.Forms.ToolStripMenuItem("Abrir log do agente")
[void]$menu.Items.Add($itemLog)

[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$itemExit = New-Object System.Windows.Forms.ToolStripMenuItem("Ocultar icone da bandeja")
[void]$menu.Items.Add($itemExit)

$notify.ContextMenuStrip = $menu

$script:lastNotifiedVersion = ""
$script:pendingVersion = ""
$script:remoteVersion = ""
$script:remoteMsiUrl = ""
$script:remoteSha256 = ""
$script:isInstalling = $false
$script:installStartedAt = [DateTime]::MinValue
$script:lastRemoteCheck = [DateTime]::MinValue
$script:serverUrl = "https://sonargrid-agent.vercel.app"

if (Test-Path $ConfigPath) {
    try {
        $cfg = Get-Content -Path $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($cfg.server_url) { $script:serverUrl = ([string]$cfg.server_url).Trim().TrimEnd("/") }
    } catch {}
}

function Parse-SemverTuple {
    param([string]$Ver)
    $clean = ([string]$Ver).Trim().TrimStart('v', 'V').Split('-')[0]
    $m = [regex]::Matches($clean, '\d+')
    $a = if ($m.Count -ge 1) { [int]$m[0].Value } else { 0 }
    $b = if ($m.Count -ge 2) { [int]$m[1].Value } else { 0 }
    $c = if ($m.Count -ge 3) { [int]$m[2].Value } else { 0 }
    return @($a, $b, $c)
}

function Is-VersionNewer {
    param([string]$Candidate, [string]$Current)
    if (-not $Candidate) { return $false }
    if (-not $Current) { return $true }
    $ca = Parse-SemverTuple $Candidate
    $cu = Parse-SemverTuple $Current
    for ($i = 0; $i -lt 3; $i++) {
        if ($ca[$i] -gt $cu[$i]) { return $true }
        if ($ca[$i] -lt $cu[$i]) { return $false }
    }
    return $false
}

function Get-InstalledAgentVersion {
    if (Test-Path $ExePath) {
        try {
            $fvi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($ExePath)
            if ($fvi.ProductVersion -and $fvi.ProductVersion -match '^\d+\.\d+\.\d+') {
                $parts = $fvi.ProductVersion.Split('.')
                return "$($parts[0]).$($parts[1]).$($parts[2])"
            }
        } catch {}
    }
    if (Test-Path $StatusPath) {
        try {
            $st = Get-Content -Path $StatusPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($st.version) { return ([string]$st.version).Trim() }
        } catch {}
    }
    return ""
}

function Check-UpdateCompletedNotification {
    param([string]$CurVer)
    if (-not (Test-Path $UpdateCompletedPath)) { return }
    try {
        $comp = Get-Content -Path $UpdateCompletedPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($comp -and ($comp.notified -eq $false)) {
            $doneVer = if ($comp.version) { ([string]$comp.version).Trim() } else { $CurVer }
            $comp | Add-Member -NotePropertyName "notified" -NotePropertyValue $true -Force
            $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::WriteAllText($UpdateCompletedPath, ($comp | ConvertTo-Json -Depth 3), $utf8NoBom)

            $script:isInstalling = $false
            $script:pendingVersion = ""
            $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
            $notify.BalloonTipTitle = "SonarGrid atualizado com sucesso!"
            $notify.BalloonTipText = "O SonarGrid Agent foi atualizado silenciosamente para a versao v${doneVer}."
            $notify.ShowBalloonTip(8000)
        }
    } catch {}
}

function Trigger-ApplyUpdate {
    if (-not $script:pendingVersion -or $script:isInstalling) { return }
    $targetVer = $script:pendingVersion
    $curVer = Get-InstalledAgentVersion
    $downloadUrl = if ($script:remoteMsiUrl) { $script:remoteMsiUrl } else { "$($script:serverUrl)/download/SonarGridAgent.msi" }
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)

    try {
        $fromPayload = @{
            from_version = $curVer
            target_version = $targetVer
            ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        } | ConvertTo-Json -Compress
        [System.IO.File]::WriteAllText($UpdatingFromPath, $fromPayload, $utf8NoBom)
    } catch {}

    # Solicita ao servico/tarefa SYSTEM que baixe (se necessario) e aplique com msiexec /qn /norestart (100% silencioso, sem UAC)
    $agentProc = Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue
    if (-not $agentProc) {
        try { & schtasks.exe /Run /TN "SonarGridAgent" 2>&1 | Out-Null } catch {}
        Start-Sleep -Seconds 2
        $agentProc = Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue
    }

    if ($agentProc) {
        try {
            $flagObj = @{
                version = $targetVer
                msi_url = $downloadUrl
                sha256 = $script:remoteSha256
            } | ConvertTo-Json -Compress
            [System.IO.File]::WriteAllText($ApplyFlagPath, $flagObj, $utf8NoBom)
            $script:isInstalling = $true
            $script:installStartedAt = [DateTime]::UtcNow
            $itemUpdate.Enabled = $false
            $itemUpdate.Text = "Atualizando silenciosamente para v${targetVer}..."
            $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
            $notify.BalloonTipTitle = "Atualizando SonarGrid Agent"
            $notify.BalloonTipText = "Instalando a versao v${targetVer} silenciosamente em segundo plano..."
            $notify.ShowBalloonTip(5000)
            return
        } catch {}
    }

    # Fallback caso o processo SYSTEM nao possa ser iniciado: baixa o MSI e instala silenciosamente com elevacao
    $tmpMsi = Join-Path $env:TEMP "SonarGridAgent-v${targetVer}.msi"
    try {
        $script:isInstalling = $true
        $script:installStartedAt = [DateTime]::UtcNow
        $itemUpdate.Enabled = $false
        $itemUpdate.Text = "Baixando v${targetVer}..."
        $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
        $notify.BalloonTipTitle = "Atualizando SonarGrid Agent"
        $notify.BalloonTipText = "Baixando e aplicando v${targetVer} silenciosamente..."
        $notify.ShowBalloonTip(4000)
        Invoke-WebRequest -Uri $downloadUrl -OutFile $tmpMsi -UseBasicParsing -TimeoutSec 120
        Start-Process -FilePath "msiexec.exe" -ArgumentList "/i `"$tmpMsi`" /qn /norestart REBOOT=ReallySuppress" -Verb RunAs
    } catch {
        $script:isInstalling = $false
        $itemUpdate.Enabled = $true
        $itemUpdate.Text = "Atualizar para v${targetVer} agora"
        $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Warning
        $notify.BalloonTipTitle = "SonarGrid Agent"
        $notify.BalloonTipText = "Falha ao atualizar para v${targetVer}: $($_.Exception.Message)"
        $notify.ShowBalloonTip(6000)
    }
}

$itemUpdate.add_Click({ Trigger-ApplyUpdate })
$itemCheckNow.add_Click({
    $script:lastRemoteCheck = [DateTime]::MinValue
    $script:lastNotifiedVersion = ""
    Update-TrayState -ManualCheck $true
})
$itemStatus.add_Click({
    if (-not (Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue)) {
        try { & schtasks.exe /Run /TN "SonarGridAgent" 2>&1 | Out-Null } catch {}
    }
})
$notify.add_BalloonTipClicked({
    if ($script:pendingVersion -and (-not $script:isInstalling)) {
        Trigger-ApplyUpdate
    }
})
$notify.add_DoubleClick({
    if ($script:pendingVersion -and (-not $script:isInstalling)) {
        Trigger-ApplyUpdate
    } elseif ($script:serverUrl) {
        Start-Process $script:serverUrl | Out-Null
    }
})
$itemOpen.add_Click({
    if ($script:serverUrl) {
        Start-Process $script:serverUrl | Out-Null
    }
})
$itemLog.add_Click({
    if (Test-Path $LogPath) {
        Start-Process "notepad.exe" -ArgumentList "`"$LogPath`"" | Out-Null
    }
})
$itemExit.add_Click({
    $timer.Stop()
    $notify.Visible = $false
    $notify.Dispose()
    [System.Windows.Forms.Application]::Exit()
})

function Update-TrayState {
    param([bool]$ManualCheck = $false)

    $curVer = Get-InstalledAgentVersion
    $verLabel = if ($curVer) { "v$curVer" } else { "" }
    $agentProc = Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue

    # Dispara alerta "SonarGrid atualizado com sucesso!" caso um upgrade silencioso tenha acabado de concluir
    Check-UpdateCompletedNotification -CurVer $curVer

    if (Test-Path $StatusPath) {
        try {
            $st = Get-Content -Path $StatusPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($st.server_url) { $script:serverUrl = ([string]$st.server_url).Trim().TrimEnd("/") }
        } catch {}
    }

    if ($agentProc) {
        $itemStatus.Text = "SonarGrid Agent $verLabel - Online".Trim()
        $itemStatus.Enabled = $false
    } else {
        $itemStatus.Text = "SonarGrid Agent $verLabel - Parado (clique p/ iniciar)".Trim()
        $itemStatus.Enabled = $true
    }

    # Se uma atualizacao silenciosa esta rodando ha menos de 3 minutos, mantem status
    if ($script:isInstalling) {
        if (([DateTime]::UtcNow - $script:installStartedAt).TotalSeconds -lt 180) {
            if ($curVer -and (-not (Is-VersionNewer $script:pendingVersion $curVer))) {
                $script:isInstalling = $false
            } else {
                return
            }
        } else {
            $script:isInstalling = $false
        }
    }

    # Consulta /api/agent/latest diretamente a cada 45 segundos (ou imediatamente no clique manual)
    $now = [DateTime]::UtcNow
    if ($ManualCheck -or (($now - $script:lastRemoteCheck).TotalSeconds -ge 45)) {
        $script:lastRemoteCheck = $now
        try {
            $qs = if ($ManualCheck) { "?refresh=true" } else { "" }
            $rel = Invoke-RestMethod -Uri "$($script:serverUrl)/api/agent/latest$qs" -TimeoutSec 8 -UseBasicParsing
            if ($rel.version) {
                $script:remoteVersion = ([string]$rel.version).Trim().TrimStart('v', 'V')
                $script:remoteMsiUrl = if ($rel.msi_versioned_url) { [string]$rel.msi_versioned_url } else { [string]$rel.msi_url }
                $script:remoteSha256 = if ($rel.msi_sha256) { ([string]$rel.msi_sha256).Trim().ToLower() } else { "" }
            }
        } catch {}
    }

    # 1) Verifica se o agente SYSTEM ja pre-baixou o MSI em update_ready.json
    if (Test-Path $UpdateReadyPath) {
        try {
            $upd = Get-Content -Path $UpdateReadyPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $ver = ([string]$upd.version).Trim().TrimStart('v', 'V')
            if ((Is-VersionNewer $ver $curVer) -and (Test-Path ([string]$upd.msi_path))) {
                $script:pendingVersion = $ver
                if ($upd.msi_url) { $script:remoteMsiUrl = [string]$upd.msi_url }
                if ($upd.sha256) { $script:remoteSha256 = [string]$upd.sha256 }
                $itemUpdate.Text = "Atualizar para v${ver} agora"
                $itemUpdate.Enabled = $true
                $tip = "SonarGrid - Atualizacao v${ver} disponivel!"
                $notify.Text = $tip.Substring(0, [Math]::Min(63, $tip.Length))
                if ($script:lastNotifiedVersion -ne $ver) {
                    $script:lastNotifiedVersion = $ver
                    $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
                    $notify.BalloonTipTitle = "Atualizacao SonarGrid v${ver} disponivel"
                    $notify.BalloonTipText = "Clique aqui ou no menu da bandeja para atualizar silenciosamente."
                    $notify.ShowBalloonTip(10000)
                }
                return
            }
        } catch {}
    }

    # 2) Verifica se o servidor reportou versao mais nova mesmo antes do pre-download concluir
    if (Is-VersionNewer $script:remoteVersion $curVer) {
        $ver = $script:remoteVersion
        $script:pendingVersion = $ver
        $itemUpdate.Text = "Atualizar para v${ver} agora"
        $itemUpdate.Enabled = $true
        $tip = "SonarGrid - Atualizacao v${ver} disponivel!"
        $notify.Text = $tip.Substring(0, [Math]::Min(63, $tip.Length))
        if ($script:lastNotifiedVersion -ne $ver) {
            $script:lastNotifiedVersion = $ver
            $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
            $notify.BalloonTipTitle = "Atualizacao SonarGrid v${ver} disponivel"
            $notify.BalloonTipText = "Clique aqui ou no menu da bandeja para atualizar silenciosamente."
            $notify.ShowBalloonTip(10000)
        }
        return
    }

    $script:pendingVersion = ""
    $itemUpdate.Text = if ($curVer) { "Agente atualizado (v${curVer})" } else { "Agente atualizado" }
    $itemUpdate.Enabled = $false
    $tipOk = if ($agentProc) { "SonarGrid Agent $verLabel - Online" } else { "SonarGrid Agent $verLabel - Parado" }
    $notify.Text = $tipOk.Substring(0, [Math]::Min(63, $tipOk.Length))

    if ($ManualCheck) {
        $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
        $notify.BalloonTipTitle = "SonarGrid Agent"
        $notify.BalloonTipText = "Voce ja esta na versao mais recente (${verLabel})."
        $notify.ShowBalloonTip(4000)
    }
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 6000
$timer.add_Tick({ Update-TrayState })
$timer.Start()

Update-TrayState
[System.Windows.Forms.Application]::Run()

if ($mutex) {
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
