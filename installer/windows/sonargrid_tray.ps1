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
$TrayMessagesPath = Join-Path $DataDir "tray_messages.json"
$TicketAlertsPath = Join-Path $DataDir "ticket_alerts.json"
$UsageMetricsPath = Join-Path $DataDir "usage_metrics.json"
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
$fontRegular = $itemUpdate.Font
$fontBold = New-Object System.Drawing.Font($fontRegular, [System.Drawing.FontStyle]::Bold)
$itemUpdate.Font = $fontBold
[void]$menu.Items.Add($itemUpdate)

$itemDownload = New-Object System.Windows.Forms.ToolStripMenuItem("Baixar instalador Windows (.msi)")
$itemDownload.Enabled = $true
$itemDownload.Font = $fontRegular
[void]$menu.Items.Add($itemDownload)

$itemTicket = New-Object System.Windows.Forms.ToolStripMenuItem("Abrir chamado de suporte TI...")
$itemTicket.Enabled = $true
$itemTicket.Visible = $false
$itemTicket.Font = $fontRegular
[void]$menu.Items.Add($itemTicket)

$itemMyTickets = New-Object System.Windows.Forms.ToolStripMenuItem("Meus chamados / Respostas TI...")
$itemMyTickets.Enabled = $true
$itemMyTickets.Visible = $false
$itemMyTickets.Font = $fontRegular
[void]$menu.Items.Add($itemMyTickets)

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
$script:flagConsumedAt = [DateTime]::MinValue
$script:lastUpdateFailed = $false
$script:failedVersion = ""
$script:balloonAction = ""
$script:isDownloadingMsi = $false
$script:downloadWebClient = $null
$script:downloadTask = $null
$script:downloadTmpPath = ""
$script:downloadDestPath = ""
$script:downloadExpectedSha = ""
$script:downloadFallbackUrl = ""
$script:downloadStartedAt = [DateTime]::MinValue
$script:lastDownloadedMsiPath = ""
$script:lastRemoteCheck = [DateTime]::MinValue
$script:serverUrl = "https://sonargrid-agent.vercel.app"
$script:agentToken = ""
$script:hostId = ""
$script:helpdeskEnabled = $false
$script:productivityEnabled = $false
$script:usageHelperLoaded = $false
$script:usageDate = (Get-Date).ToString("yyyy-MM-dd")
$script:usageActiveSec = 0
$script:usageIdleSec = 0
$script:usageApps = @{}
$script:lastUsageSampleAt = [DateTime]::UtcNow
$script:lastUsageFlushAt = [DateTime]::MinValue
$script:openPopupForms = New-Object System.Collections.ArrayList
$script:notifiedTicketReplyKeys = @{}
$script:unreadTicketRepliesCount = 0

function Load-AgentConfig {
    $candidates = @($ConfigPath, (Join-Path $ScriptDir "config.json"))
    foreach ($p in $candidates) {
        if (-not $p -or (-not (Test-Path $p))) { continue }
        try {
            $raw = [System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8)
            if ($raw) { $raw = $raw.TrimStart([char]0xFEFF) }
            $cfg = $raw | ConvertFrom-Json
            if ($cfg.server_url) { $script:serverUrl = ([string]$cfg.server_url).Trim().TrimEnd("/") }
            $tok = ""
            if ($cfg.agent_token) {
                $tok = ([string]$cfg.agent_token).Trim()
            } elseif ($cfg.token) {
                $tok = ([string]$cfg.token).Trim()
            }
            if ($tok) { $script:agentToken = $tok }
            if ($cfg.host_id) { $script:hostId = ([string]$cfg.host_id).Trim() }
            if ($tok) { break }
        } catch {}
    }
}

Load-AgentConfig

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

function Set-TrayTooltip {
    param([string]$Text)
    if (-not $Text) { return }
    $maxLen = [Math]::Min(63, $Text.Length)
    $notify.Text = $Text.Substring(0, $maxLen)
}

function Update-DownloadMenuItem {
    if ($script:isDownloadingMsi) {
        $itemDownload.Enabled = $false
        $itemDownload.Font = $fontBold
        $itemDownload.Text = "Baixando instalador (.msi)..."
        return
    }
    $itemDownload.Enabled = $true
    if ($script:lastUpdateFailed -and $script:failedVersion) {
        $itemDownload.Font = $fontBold
        $itemDownload.Text = "Baixar instalador v$($script:failedVersion) (.msi) - Instalar manualmente"
        return
    }
    $dlVer = if ($script:pendingVersion) { $script:pendingVersion } elseif ($script:remoteVersion) { $script:remoteVersion } else { "" }
    $itemDownload.Font = $fontRegular
    $itemDownload.Text = if ($dlVer) { "Baixar instalador v${dlVer} (.msi)" } else { "Baixar instalador Windows (.msi)" }
}

function Set-UpdateFailedState {
    param([string]$TargetVer, [string]$Reason = "")
    $null = $Reason
    $script:isInstalling = $false
    $script:flagConsumedAt = [DateTime]::MinValue
    $script:lastUpdateFailed = $true
    $script:failedVersion = $TargetVer
    if (Test-Path $ApplyFlagPath) {
        try { Remove-Item -Path $ApplyFlagPath -Force -ErrorAction SilentlyContinue } catch {}
    }
    if ($TargetVer) {
        $itemUpdate.Enabled = $true
        $itemUpdate.Text = "Tentar atualizar novamente (v${TargetVer})"
    }
    Update-DownloadMenuItem
    Set-TrayTooltip "SonarGrid - Falha no update (clique p/ baixar)"
    $script:balloonAction = "download_msi"
    $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Warning
    $notify.BalloonTipTitle = if ($TargetVer) { "Falha na atualizacao automatica (v${TargetVer})" } else { "Falha na atualizacao automatica" }
    $notify.BalloonTipText = "Clique aqui ou no icone da bandeja em 'Baixar instalador' para fazer o download do .msi."
    $notify.ShowBalloonTip(8000)
}

function Get-UserDownloadsDir {
    $dlDir = ""
    try {
        $regVal = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders" -Name "{374DE290-123F-4565-9164-39C4925E467B}" -ErrorAction SilentlyContinue
        if ($regVal -and $regVal."{374DE290-123F-4565-9164-39C4925E467B}") {
            $dlDir = [string]$regVal."{374DE290-123F-4565-9164-39C4925E467B}"
        }
    } catch {}
    if (-not $dlDir -and $env:USERPROFILE) {
        $dlDir = Join-Path $env:USERPROFILE "Downloads"
    }
    if (-not $dlDir) {
        $dlDir = [Environment]::GetFolderPath("Desktop")
    }
    if (-not $dlDir) {
        $dlDir = $env:TEMP
    }
    try {
        if (-not (Test-Path $dlDir)) {
            New-Item -ItemType Directory -Force -Path $dlDir | Out-Null
        }
    } catch {
        $dlDir = $env:TEMP
    }
    return $dlDir
}

function Open-BrowserDownload {
    param([string]$Url)
    $script:balloonAction = ""
    try {
        Start-Process $Url | Out-Null
    } catch {}
    $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
    $notify.BalloonTipTitle = "SonarGrid Agent"
    $notify.BalloonTipText = "Abrindo download do instalador (.msi) no navegador padrao..."
    $notify.ShowBalloonTip(5000)
}

function Complete-LocalInstallerDownload {
    param([string]$SavedPath)
    $script:lastDownloadedMsiPath = $SavedPath
    Update-DownloadMenuItem
    try {
        Start-Process "explorer.exe" -ArgumentList "/select,`"$SavedPath`"" | Out-Null
    } catch {}
    $script:balloonAction = "open_downloaded_msi"
    $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
    $notify.BalloonTipTitle = "Download concluido!"
    $notify.BalloonTipText = "Instalador salvo em: $SavedPath (clique para executar)."
    $notify.ShowBalloonTip(8000)
}

function Trigger-DownloadInstaller {
    if ($script:isDownloadingMsi) { return }

    if (-not $script:remoteVersion) {
        try {
            $rel = Invoke-RestMethod -Uri "$($script:serverUrl)/api/agent/latest?refresh=true" -TimeoutSec 5 -UseBasicParsing
            if ($rel.version) {
                $script:remoteVersion = ([string]$rel.version).Trim().TrimStart('v', 'V')
                $script:remoteMsiUrl = if ($rel.msi_versioned_url) { [string]$rel.msi_versioned_url } else { [string]$rel.msi_url }
                $script:remoteSha256 = if ($rel.msi_sha256) { ([string]$rel.msi_sha256).Trim().ToLower() } else { "" }
            }
        } catch {}
    }

    $targetVer = if ($script:pendingVersion) { $script:pendingVersion } elseif ($script:remoteVersion) { $script:remoteVersion } else { "" }
    $downloadUrl = if ($script:remoteMsiUrl) { $script:remoteMsiUrl } else { "$($script:serverUrl)/download/SonarGridAgent.msi" }
    $expectedSha = if ($script:remoteSha256) { $script:remoteSha256.Trim().ToLower() } else { "" }
    $fileName = if ($targetVer) { "SonarGridAgent-v${targetVer}.msi" } else { "SonarGridAgent.msi" }
    $downloadsDir = Get-UserDownloadsDir
    $destPath = Join-Path $downloadsDir $fileName

    # Tenta copiar rapidamente de um MSI ja baixado e validado em ProgramData
    $candidates = @()
    if (Test-Path $UpdateReadyPath) {
        try {
            $upd = Get-Content -Path $UpdateReadyPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $updVer = ([string]$upd.version).Trim().TrimStart('v', 'V')
            if ($upd.msi_path -and ((-not $targetVer) -or ($updVer -eq $targetVer))) {
                $candidates += [string]$upd.msi_path
            }
        } catch {}
    }
    if ($targetVer) {
        $candidates += (Join-Path $DataDir "SonarGridAgent-${targetVer}.msi")
    }

    foreach ($cand in $candidates) {
        if (-not $cand -or (-not (Test-Path $cand))) { continue }
        try {
            $itemInfo = Get-Item -Path $cand -ErrorAction Stop
            if ($itemInfo.Length -le 100000) { continue }
            $hashOk = $true
            if ($expectedSha) {
                $actualHash = (Get-FileHash -Path $cand -Algorithm SHA256 -ErrorAction Stop).Hash.ToLower()
                if ($actualHash -ne $expectedSha) { $hashOk = $false }
            }
            if ($hashOk) {
                $finalDest = $destPath
                try {
                    Copy-Item -Path $cand -Destination $finalDest -Force -ErrorAction Stop
                } catch {
                    $stamp = (Get-Date).ToString("yyyyMMdd_HHmmss")
                    $altName = if ($targetVer) { "SonarGridAgent-v${targetVer}_${stamp}.msi" } else { "SonarGridAgent_${stamp}.msi" }
                    $finalDest = Join-Path $downloadsDir $altName
                    Copy-Item -Path $cand -Destination $finalDest -Force -ErrorAction Stop
                }
                Complete-LocalInstallerDownload -SavedPath $finalDest
                return
            }
        } catch {}
    }

    # Download assincrono nao-bloqueante para a pasta Downloads
    $tmpPath = "$destPath.part"
    if (Test-Path $tmpPath) {
        try { Remove-Item -Path $tmpPath -Force -ErrorAction SilentlyContinue } catch {}
    }
    $wc = $null
    try {
        $wc = New-Object System.Net.WebClient
        $wc.Headers.Add("User-Agent", "SonarGridAgentTray")
        $task = $wc.DownloadFileTaskAsync([Uri]$downloadUrl, $tmpPath)
        $script:isDownloadingMsi = $true
        $script:downloadWebClient = $wc
        $script:downloadTask = $task
        $script:downloadTmpPath = $tmpPath
        $script:downloadDestPath = $destPath
        $script:downloadExpectedSha = $expectedSha
        $script:downloadFallbackUrl = $downloadUrl
        $script:downloadStartedAt = [DateTime]::UtcNow
        $timer.Interval = 1000
        Update-DownloadMenuItem
        $script:balloonAction = ""
        $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
        $notify.BalloonTipTitle = "SonarGrid Agent"
        $notify.BalloonTipText = "Baixando $fileName para a pasta Downloads..."
        $notify.ShowBalloonTip(5000)
    } catch {
        if ($wc) {
            try { $wc.Dispose() } catch {}
        }
        $script:isDownloadingMsi = $false
        $script:downloadWebClient = $null
        $script:downloadTask = $null
        Update-DownloadMenuItem
        Open-BrowserDownload -Url $downloadUrl
    }
}

function Check-DownloadProgress {
    if (-not $script:isDownloadingMsi) { return }
    $task = $script:downloadTask
    $wc = $script:downloadWebClient
    $tmpPath = $script:downloadTmpPath
    $destPath = $script:downloadDestPath
    $expectedSha = $script:downloadExpectedSha
    $fallbackUrl = $script:downloadFallbackUrl

    if (-not $task) {
        $script:isDownloadingMsi = $false
        $timer.Interval = 6000
        Update-DownloadMenuItem
        return
    }

    if ((-not $task.IsCompleted) -and (([DateTime]::UtcNow - $script:downloadStartedAt).TotalSeconds -ge 180)) {
        try { if ($wc) { $wc.CancelAsync(); $wc.Dispose() } } catch {}
        if ($tmpPath -and (Test-Path $tmpPath)) {
            try { Remove-Item -Path $tmpPath -Force -ErrorAction SilentlyContinue } catch {}
        }
        $script:isDownloadingMsi = $false
        $script:downloadWebClient = $null
        $script:downloadTask = $null
        $timer.Interval = 6000
        Update-DownloadMenuItem
        Open-BrowserDownload -Url $fallbackUrl
        return
    }

    if (-not $task.IsCompleted) { return }

    $script:isDownloadingMsi = $false
    $script:downloadWebClient = $null
    $script:downloadTask = $null
    $timer.Interval = 6000
    if ($wc) {
        try { $wc.Dispose() } catch {}
    }

    $ok = (-not $task.IsFaulted) -and (-not $task.IsCanceled) -and ($tmpPath) -and (Test-Path $tmpPath)
    if ($ok) {
        try {
            $fi = Get-Item -Path $tmpPath -ErrorAction Stop
            if ($fi.Length -le 100000) { $ok = $false }
        } catch {
            $ok = $false
        }
    }
    if ($ok -and $expectedSha) {
        try {
            $actualHash = (Get-FileHash -Path $tmpPath -Algorithm SHA256 -ErrorAction Stop).Hash.ToLower()
            if ($actualHash -ne $expectedSha) { $ok = $false }
        } catch {
            $ok = $false
        }
    }

    if (-not $ok) {
        if ($tmpPath -and (Test-Path $tmpPath)) {
            try { Remove-Item -Path $tmpPath -Force -ErrorAction SilentlyContinue } catch {}
        }
        Update-DownloadMenuItem
        Open-BrowserDownload -Url $fallbackUrl
        return
    }

    $finalDest = $destPath
    try {
        Move-Item -Path $tmpPath -Destination $finalDest -Force -ErrorAction Stop
    } catch {
        try {
            $stamp = (Get-Date).ToString("yyyyMMdd_HHmmss")
            $parentDir = Split-Path -Parent $destPath
            $baseName = [System.IO.Path]::GetFileNameWithoutExtension($destPath)
            $finalDest = Join-Path $parentDir "${baseName}_${stamp}.msi"
            Move-Item -Path $tmpPath -Destination $finalDest -Force -ErrorAction Stop
        } catch {
            if (Test-Path $tmpPath) {
                try { Remove-Item -Path $tmpPath -Force -ErrorAction SilentlyContinue } catch {}
            }
            Update-DownloadMenuItem
            Open-BrowserDownload -Url $fallbackUrl
            return
        }
    }
    Complete-LocalInstallerDownload -SavedPath $finalDest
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
            $script:flagConsumedAt = [DateTime]::MinValue
            $script:lastUpdateFailed = $false
            $script:failedVersion = ""
            $script:pendingVersion = ""
            $script:balloonAction = ""
            Update-DownloadMenuItem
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

    $script:flagConsumedAt = [DateTime]::MinValue
    $script:lastUpdateFailed = $false
    $script:failedVersion = ""
    $script:balloonAction = ""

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
            Update-DownloadMenuItem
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
        Update-DownloadMenuItem
        $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
        $notify.BalloonTipTitle = "Atualizando SonarGrid Agent"
        $notify.BalloonTipText = "Baixando e aplicando v${targetVer} silenciosamente..."
        $notify.ShowBalloonTip(4000)
        $ProgressPreference = "SilentlyContinue"
        Invoke-WebRequest -Uri $downloadUrl -OutFile $tmpMsi -UseBasicParsing -TimeoutSec 120
        Start-Process -FilePath "msiexec.exe" -ArgumentList "/i `"$tmpMsi`" /qn /norestart REBOOT=ReallySuppress" -Verb RunAs
    } catch {
        Set-UpdateFailedState -TargetVer $targetVer -Reason $_.Exception.Message
    }
}

function Show-SupportTicketDialog {
    $form = New-Object System.Windows.Forms.Form
    $form.Text = "SonarGrid - Abrir Chamado de Suporte TI"
    $form.Size = New-Object System.Drawing.Size(440, 390)
    $form.StartPosition = "CenterScreen"
    $form.FormBorderStyle = "FixedDialog"
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true

    $lblTitle = New-Object System.Windows.Forms.Label
    $lblTitle.Text = "Assunto do chamado:"
    $lblTitle.Location = New-Object System.Drawing.Point(16, 14)
    $lblTitle.AutoSize = $true
    $form.Controls.Add($lblTitle)

    $txtTitle = New-Object System.Windows.Forms.TextBox
    $txtTitle.Location = New-Object System.Drawing.Point(16, 36)
    $txtTitle.Size = New-Object System.Drawing.Size(392, 24)
    $form.Controls.Add($txtTitle)

    $lblPriority = New-Object System.Windows.Forms.Label
    $lblPriority.Text = "Prioridade:"
    $lblPriority.Location = New-Object System.Drawing.Point(16, 70)
    $lblPriority.AutoSize = $true
    $form.Controls.Add($lblPriority)

    $cmbPriority = New-Object System.Windows.Forms.ComboBox
    $cmbPriority.Location = New-Object System.Drawing.Point(16, 92)
    $cmbPriority.Size = New-Object System.Drawing.Size(185, 24)
    $cmbPriority.DropDownStyle = "DropDownList"
    [void]$cmbPriority.Items.AddRange(@("baixa", "media", "alta", "critica"))
    $cmbPriority.SelectedIndex = 1
    $form.Controls.Add($cmbPriority)

    $lblCat = New-Object System.Windows.Forms.Label
    $lblCat.Text = "Categoria:"
    $lblCat.Location = New-Object System.Drawing.Point(220, 70)
    $lblCat.AutoSize = $true
    $form.Controls.Add($lblCat)

    $cmbCat = New-Object System.Windows.Forms.ComboBox
    $cmbCat.Location = New-Object System.Drawing.Point(220, 92)
    $cmbCat.Size = New-Object System.Drawing.Size(188, 24)
    $cmbCat.DropDownStyle = "DropDownList"
    [void]$cmbCat.Items.AddRange(@("Suporte", "Hardware", "Software", "Rede", "Acesso"))
    $cmbCat.SelectedIndex = 0
    $form.Controls.Add($cmbCat)

    $lblDesc = New-Object System.Windows.Forms.Label
    $lblDesc.Text = "Descreva o problema:"
    $lblDesc.Location = New-Object System.Drawing.Point(16, 128)
    $lblDesc.AutoSize = $true
    $form.Controls.Add($lblDesc)

    $txtDesc = New-Object System.Windows.Forms.TextBox
    $txtDesc.Location = New-Object System.Drawing.Point(16, 150)
    $txtDesc.Size = New-Object System.Drawing.Size(392, 140)
    $txtDesc.Multiline = $true
    $txtDesc.ScrollBars = "Vertical"
    $form.Controls.Add($txtDesc)

    $btnSend = New-Object System.Windows.Forms.Button
    $btnSend.Text = "Enviar chamado"
    $btnSend.Location = New-Object System.Drawing.Point(278, 304)
    $btnSend.Size = New-Object System.Drawing.Size(130, 30)
    $btnSend.DialogResult = [System.Windows.Forms.DialogResult]::OK
    $form.Controls.Add($btnSend)

    $btnCancel = New-Object System.Windows.Forms.Button
    $btnCancel.Text = "Cancelar"
    $btnCancel.Location = New-Object System.Drawing.Point(180, 304)
    $btnCancel.Size = New-Object System.Drawing.Size(90, 30)
    $btnCancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
    $form.Controls.Add($btnCancel)

    $form.AcceptButton = $btnSend
    $form.CancelButton = $btnCancel

    try {
        $result = $form.ShowDialog()
        if ($result -ne [System.Windows.Forms.DialogResult]::OK) { return }
        $t = $txtTitle.Text.Trim()
        if ($t.Length -lt 2) {
            [System.Windows.Forms.MessageBox]::Show("Informe um assunto valido para abrir o chamado.", "SonarGrid", "OK", "Warning") | Out-Null
            return
        }
        Load-AgentConfig
        $hid = if ($script:hostId) { $script:hostId } else { $env:COMPUTERNAME }
        $rawPrio = ([string]$cmbPriority.SelectedItem).Trim().ToLower()
        $prioKey = switch ($rawPrio) {
            "baixa" { "low" }
            "alta" { "high" }
            "critica" { "critical" }
            default { "normal" }
        }
        $payloadObj = @{
            host_id = $hid
            title = $t
            description = $txtDesc.Text.Trim()
            priority = $prioKey
            category = [string]$cmbCat.SelectedItem
            requester_name = "$env:USERNAME"
        }
        $jsonBytes = [System.Text.Encoding]::UTF8.GetBytes(($payloadObj | ConvertTo-Json -Compress))
        $headers = @{ "Content-Type" = "application/json; charset=utf-8" }
        if ($script:agentToken) { $headers["X-Agent-Token"] = $script:agentToken }
        $resp = Invoke-RestMethod -Method Post -Uri "$($script:serverUrl)/api/agent/tickets" -Headers $headers -Body $jsonBytes -TimeoutSec 12
        $ticketCode = if ($resp.ticket -and $resp.ticket.ticket_number) {
            "#$($resp.ticket.ticket_number)"
        } elseif ($resp.ticket -and $resp.ticket.code) {
            [string]$resp.ticket.code
        } else {
            "OK"
        }
        $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
        $notify.BalloonTipTitle = "Chamado aberto com sucesso"
        $notify.BalloonTipText = "Protocolo: $ticketCode. A equipe de TI foi notificada."
        $notify.ShowBalloonTip(7000)
    } catch {
        $errDetail = $_.Exception.Message
        try {
            if ($_.Exception.Response) {
                $sr = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
                $bodyText = $sr.ReadToEnd()
                $sr.Close()
                if ($bodyText) {
                    $errObj = $bodyText | ConvertFrom-Json -ErrorAction SilentlyContinue
                    if ($errObj -and $errObj.detail) {
                        $errDetail = "$errDetail ($($errObj.detail))"
                    }
                }
            }
        } catch {}
        $hasTok = if ($script:agentToken) { "sim" } else { "nao" }
        [System.Windows.Forms.MessageBox]::Show("Nao foi possivel enviar o chamado: $errDetail [token=$hasTok]", "SonarGrid", "OK", "Error") | Out-Null
    } finally {
        $form.Dispose()
    }
}

function Show-CorporatePopupForm {
    param([string]$Title, [string]$Body, [string]$Severity = "info")
    $pForm = New-Object System.Windows.Forms.Form
    $pForm.Text = if ($Title) { $Title } else { "Aviso da TI - SonarGrid" }
    $pForm.Size = New-Object System.Drawing.Size(440, 260)
    $pForm.StartPosition = "CenterScreen"
    $pForm.FormBorderStyle = "FixedDialog"
    $pForm.MaximizeBox = $false
    $pForm.MinimizeBox = $false
    $pForm.TopMost = $true

    $banner = New-Object System.Windows.Forms.Label
    $banner.Text = if ($Title) { $Title } else { "Comunicado da TI" }
    $banner.Location = New-Object System.Drawing.Point(16, 14)
    $banner.Size = New-Object System.Drawing.Size(394, 24)
    $banner.Font = $fontBold
    $banner.ForeColor = if ($Severity -eq "critical") {
        [System.Drawing.Color]::Firebrick
    } elseif ($Severity -eq "warning") {
        [System.Drawing.Color]::DarkOrange
    } else {
        [System.Drawing.Color]::SteelBlue
    }
    $pForm.Controls.Add($banner)

    $txtBody = New-Object System.Windows.Forms.TextBox
    $txtBody.Location = New-Object System.Drawing.Point(16, 46)
    $txtBody.Size = New-Object System.Drawing.Size(394, 126)
    $txtBody.Multiline = $true
    $txtBody.ReadOnly = $true
    $txtBody.ScrollBars = "Vertical"
    $txtBody.Text = $Body
    $pForm.Controls.Add($txtBody)

    $btnOk = New-Object System.Windows.Forms.Button
    $btnOk.Text = "Ciente / Fechar"
    $btnOk.Location = New-Object System.Drawing.Point(280, 182)
    $btnOk.Size = New-Object System.Drawing.Size(130, 30)
    $btnOk.add_Click({
        param($s, $ev)
        $null = $ev
        $parentF = $s.FindForm()
        if ($parentF) { $parentF.Close() }
    })
    $pForm.Controls.Add($btnOk)
    $pForm.add_FormClosed({
        param($s, $ev)
        $null = $ev
        try { [void]$script:openPopupForms.Remove($s) } catch {}
        try { $s.Dispose() } catch {}
    })
    [void]$script:openPopupForms.Add($pForm)
    $pForm.Show()
}

function Check-CorporatePopupMessages {
    if (-not (Test-Path $TrayMessagesPath)) { return }
    try {
        $raw = Get-Content -Path $TrayMessagesPath -Raw -Encoding UTF8
        if (-not $raw -or -not $raw.Trim()) { return }
        $items = @($raw | ConvertFrom-Json)
        if ($items.Count -eq 0) { return }
        $toShow = @()
        $changed = $false
        foreach ($m in $items) {
            if ($null -eq $m) { continue }
            if ($m.shown -eq $false) {
                $m | Add-Member -NotePropertyName "shown" -NotePropertyValue $true -Force
                $toShow += @{
                    title = [string]$m.title
                    body = [string]$m.body
                    severity = [string]$m.severity
                }
                $changed = $true
            }
        }
        if ($changed) {
            $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::WriteAllText($TrayMessagesPath, ($items | ConvertTo-Json -Depth 4), $utf8NoBom)
            foreach ($p in $toShow) {
                Show-CorporatePopupForm -Title $p.title -Body $p.body -Severity $p.severity
            }
        }
    } catch {}
}

function Ensure-UsageWin32Helper {
    if ($script:usageHelperLoaded) { return $true }
    try {
        $csCode = @"
using System;
using System.Runtime.InteropServices;
public static class SonarGridWin32Usage {
    [StructLayout(LayoutKind.Sequential)]
    public struct LASTINPUTINFO {
        public uint cbSize;
        public uint dwTime;
    }
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")]
    public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
    public static uint GetIdleSeconds() {
        LASTINPUTINFO lii = new LASTINPUTINFO();
        lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
        if (!GetLastInputInfo(ref lii)) return 0;
        uint elapsed = unchecked((uint)Environment.TickCount - lii.dwTime);
        return elapsed / 1000u;
    }
}
"@
        Add-Type -TypeDefinition $csCode -ErrorAction Stop
        $script:usageHelperLoaded = $true
        return $true
    } catch {
        return $false
    }
}

function Update-ProductivitySample {
    if (-not $script:productivityEnabled) { return }
    if (-not (Ensure-UsageWin32Helper)) { return }
    $now = [DateTime]::UtcNow
    $today = (Get-Date).ToString("yyyy-MM-dd")
    if ($script:usageDate -ne $today) {
        $script:usageDate = $today
        $script:usageActiveSec = 0
        $script:usageIdleSec = 0
        $script:usageApps = @{}
    }
    $dt = [int][Math]::Round(($now - $script:lastUsageSampleAt).TotalSeconds)
    $script:lastUsageSampleAt = $now
    if ($dt -le 0) { return }
    if ($dt -gt 60) { $dt = 60 }

    try {
        $idleSec = [SonarGridWin32Usage]::GetIdleSeconds()
        if ($idleSec -ge 300) {
            $script:usageIdleSec += $dt
        } else {
            $script:usageActiveSec += $dt
            $hwnd = [SonarGridWin32Usage]::GetForegroundWindow()
            if ($hwnd -ne [IntPtr]::Zero) {
                $pidOut = [uint32]0
                [void][SonarGridWin32Usage]::GetWindowThreadProcessId($hwnd, [ref]$pidOut)
                if ($pidOut -gt 0) {
                    $proc = Get-Process -Id $pidOut -ErrorAction SilentlyContinue
                    if ($proc -and $proc.ProcessName) {
                        $pName = $proc.ProcessName.ToLower().Trim()
                        if ($pName) {
                            $prev = if ($script:usageApps.ContainsKey($pName)) { [int]$script:usageApps[$pName] } else { 0 }
                            $script:usageApps[$pName] = $prev + $dt
                        }
                    }
                }
            }
        }
    } catch {}

    if (($now - $script:lastUsageFlushAt).TotalSeconds -ge 60) {
        $script:lastUsageFlushAt = $now
        try {
            $appsOut = @{}
            foreach ($entry in ($script:usageApps.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 25)) {
                $appsOut[$entry.Key] = [int]$entry.Value
            }
            $usagePayload = @{
                date = $script:usageDate
                active_seconds = [int]$script:usageActiveSec
                idle_seconds = [int]$script:usageIdleSec
                top_apps = $appsOut
                updated_at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            }
            $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::WriteAllText($UsageMetricsPath, ($usagePayload | ConvertTo-Json -Depth 4 -Compress), $utf8NoBom)
        } catch {}
    }
}

$itemUpdate.add_Click({ Trigger-ApplyUpdate })
$itemDownload.add_Click({ Trigger-DownloadInstaller })
function Check-TicketReplyAlerts {
    if (-not $script:helpdeskEnabled) {
        $script:unreadTicketRepliesCount = 0
        $itemMyTickets.Visible = $false
        return
    }
    $itemMyTickets.Visible = $true
    $alerts = @()
    if (Test-Path $TicketAlertsPath) {
        try {
            $raw = [System.IO.File]::ReadAllText($TicketAlertsPath, [System.Text.Encoding]::UTF8)
            if ($raw) { $raw = $raw.TrimStart([char]0xFEFF) }
            if ($raw -and $raw.Trim()) {
                $parsed = $raw | ConvertFrom-Json
                if ($parsed -is [System.Array]) {
                    $alerts = $parsed
                } elseif ($null -ne $parsed) {
                    $alerts = @($parsed)
                }
            }
        } catch {}
    }
    $count = $alerts.Count
    $script:unreadTicketRepliesCount = $count
    if ($count -gt 0) {
        $itemMyTickets.Font = $fontBold
        $itemMyTickets.Text = "Meus chamados ($count nova(s) resposta(s))..."
        foreach ($al in $alerts) {
            if ($null -eq $al -or (-not $al.id)) { continue }
            $key = "$($al.id)|$($al.last_comment_at)"
            if (-not $script:notifiedTicketReplyKeys.ContainsKey($key)) {
                $script:notifiedTicketReplyKeys[$key] = $true
                $numTxt = if ($al.ticket_number) { "#$($al.ticket_number)" } else { "" }
                $who = if ($al.last_comment_by) { [string]$al.last_comment_by } else { "Suporte TI" }
                $snippet = if ($al.last_comment_body) { [string]$al.last_comment_body } else { "Voce recebeu uma nova resposta." }
                if ($snippet.Length -gt 140) { $snippet = $snippet.Substring(0, 140) + "..." }
                $script:balloonAction = "open_tickets"
                $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
                $notify.BalloonTipTitle = "Resposta da TI no chamado $numTxt"
                $notify.BalloonTipText = "${who}: $snippet (clique para responder)"
                $notify.ShowBalloonTip(9000)
                break
            }
        }
    } else {
        $itemMyTickets.Font = $fontRegular
        $itemMyTickets.Text = "Meus chamados / Respostas TI..."
    }
}

function Show-MyTicketsDialog {
    Load-AgentConfig
    $hid = if ($script:hostId) { $script:hostId } else { $env:COMPUTERNAME }
    $headers = @{ "Content-Type" = "application/json; charset=utf-8" }
    if ($script:agentToken) { $headers["X-Agent-Token"] = $script:agentToken }

    $tickets = @()
    try {
        $resp = Invoke-RestMethod -Method Get -Uri "$($script:serverUrl)/api/agent/tickets/$hid" -Headers $headers -TimeoutSec 12
        if ($resp -and $resp.items) {
            if ($resp.items -is [System.Array]) { $tickets = $resp.items } else { $tickets = @($resp.items) }
        }
    } catch {
        [System.Windows.Forms.MessageBox]::Show("Nao foi possivel carregar os chamados: $($_.Exception.Message)", "SonarGrid", "OK", "Error") | Out-Null
        return
    }

    $form = New-Object System.Windows.Forms.Form
    $form.Text = "SonarGrid - Meus Chamados / Respostas TI"
    $form.Size = New-Object System.Drawing.Size(700, 480)
    $form.StartPosition = "CenterScreen"
    $form.FormBorderStyle = "FixedDialog"
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true

    $lst = New-Object System.Windows.Forms.ListBox
    $lst.Location = New-Object System.Drawing.Point(14, 14)
    $lst.Size = New-Object System.Drawing.Size(250, 380)
    foreach ($tk in $tickets) {
        $flag = if ($tk.unread_for_user) { "[NOVA] " } else { "" }
        $num = if ($tk.ticket_number) { "#$($tk.ticket_number) " } else { "" }
        [void]$lst.Items.Add("${flag}${num}$($tk.title)")
    }
    $form.Controls.Add($lst)

    $txtHistory = New-Object System.Windows.Forms.TextBox
    $txtHistory.Location = New-Object System.Drawing.Point(278, 14)
    $txtHistory.Size = New-Object System.Drawing.Size(392, 270)
    $txtHistory.Multiline = $true
    $txtHistory.ReadOnly = $true
    $txtHistory.ScrollBars = "Vertical"
    $form.Controls.Add($txtHistory)

    $lblReply = New-Object System.Windows.Forms.Label
    $lblReply.Text = "Sua resposta / questionamento:"
    $lblReply.Location = New-Object System.Drawing.Point(278, 294)
    $lblReply.AutoSize = $true
    $form.Controls.Add($lblReply)

    $txtReply = New-Object System.Windows.Forms.TextBox
    $txtReply.Location = New-Object System.Drawing.Point(278, 314)
    $txtReply.Size = New-Object System.Drawing.Size(392, 78)
    $txtReply.Multiline = $true
    $txtReply.ScrollBars = "Vertical"
    $form.Controls.Add($txtReply)

    $btnReply = New-Object System.Windows.Forms.Button
    $btnReply.Text = "Enviar resposta"
    $btnReply.Location = New-Object System.Drawing.Point(530, 402)
    $btnReply.Size = New-Object System.Drawing.Size(140, 28)
    $form.Controls.Add($btnReply)

    $btnClose = New-Object System.Windows.Forms.Button
    $btnClose.Text = "Fechar"
    $btnClose.Location = New-Object System.Drawing.Point(430, 402)
    $btnClose.Size = New-Object System.Drawing.Size(90, 28)
    $btnClose.add_Click({
        param($s, $ev)
        $null = $ev
        $pf = $s.FindForm()
        if ($pf) { $pf.Close() }
    })
    $form.Controls.Add($btnClose)

    $script:dlgTickets = $tickets
    $renderSelected = {
        $idx = $lst.SelectedIndex
        if ($idx -lt 0 -or $idx -ge $script:dlgTickets.Count) {
            $txtHistory.Text = "Nenhum chamado selecionado."
            return
        }
        $tk = $script:dlgTickets[$idx]
        $lines = @()
        $lines += "Chamado #$($tk.ticket_number) - $($tk.title)"
        $lines += "Status: $($tk.status) | Prioridade: $($tk.priority)"
        $lines += "----------------------------------------"
        if ($tk.description) {
            $lines += "[Abertura] $($tk.description)"
            $lines += ""
        }
        $comments = @()
        if ($tk.comments) {
            if ($tk.comments -is [System.Array]) { $comments = $tk.comments } else { $comments = @($tk.comments) }
        }
        foreach ($c in $comments) {
            $roleTag = if ($c.role -eq "user") { "Voce" } else { "TI" }
            $lines += "[$roleTag - $($c.author)]: $($c.body)"
        }
        $txtHistory.Text = ($lines -join "`r`n")
        if ($tk.unread_for_user) {
            try {
                Invoke-RestMethod -Method Post -Uri "$($script:serverUrl)/api/agent/tickets/$($tk.id)/read" -Headers $headers -TimeoutSec 8 | Out-Null
                $tk.unread_for_user = $false
            } catch {}
        }
    }

    $lst.add_SelectedIndexChanged($renderSelected)
    $btnReply.add_Click({
        $idx = $lst.SelectedIndex
        if ($idx -lt 0 -or $idx -ge $script:dlgTickets.Count) { return }
        $replyBody = $txtReply.Text.Trim()
        if (-not $replyBody) {
            [System.Windows.Forms.MessageBox]::Show("Digite sua resposta ou questionamento.", "SonarGrid", "OK", "Warning") | Out-Null
            return
        }
        $tk = $script:dlgTickets[$idx]
        try {
            $pObj = @{ author = "$env:USERNAME"; body = $replyBody }
            $jb = [System.Text.Encoding]::UTF8.GetBytes(($pObj | ConvertTo-Json -Compress))
            $r = Invoke-RestMethod -Method Post -Uri "$($script:serverUrl)/api/agent/tickets/$($tk.id)/comments" -Headers $headers -Body $jb -TimeoutSec 12
            if ($r -and $r.ticket) {
                $script:dlgTickets[$idx] = $r.ticket
            }
            $txtReply.Text = ""
            & $renderSelected
            $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
            $notify.BalloonTipTitle = "Resposta enviada"
            $notify.BalloonTipText = "A equipe de TI foi alertada no chamado #$($tk.ticket_number)."
            $notify.ShowBalloonTip(5000)
        } catch {
            [System.Windows.Forms.MessageBox]::Show("Erro ao enviar resposta: $($_.Exception.Message)", "SonarGrid", "OK", "Error") | Out-Null
        }
    })

    if ($tickets.Count -gt 0) {
        $lst.SelectedIndex = 0
        & $renderSelected
    } else {
        $txtHistory.Text = "Nenhum chamado encontrado para este equipamento."
    }

    try {
        [void]$form.ShowDialog()
    } finally {
        $form.Dispose()
    }
    Check-TicketReplyAlerts
}

$itemTicket.add_Click({ Show-SupportTicketDialog })
$itemMyTickets.add_Click({ Show-MyTicketsDialog })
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
    if ($script:balloonAction -eq "open_tickets") {
        Show-MyTicketsDialog
    } elseif ($script:balloonAction -eq "download_msi") {
        Trigger-DownloadInstaller
    } elseif ($script:balloonAction -eq "open_downloaded_msi") {
        if ($script:lastDownloadedMsiPath -and (Test-Path $script:lastDownloadedMsiPath)) {
            try { Start-Process -FilePath $script:lastDownloadedMsiPath | Out-Null } catch {}
        }
    } elseif ($script:balloonAction -eq "apply_update") {
        if ($script:pendingVersion -and (-not $script:isInstalling)) {
            Trigger-ApplyUpdate
        }
    } elseif ($script:pendingVersion -and (-not $script:isInstalling)) {
        Trigger-ApplyUpdate
    }
})
$notify.add_MouseUp({
    param($sender, $e)
    if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
        try {
            $mi = [System.Windows.Forms.NotifyIcon].GetMethod(
                "ShowContextMenu",
                [System.Reflection.BindingFlags]::Instance -bor [System.Reflection.BindingFlags]::NonPublic
            )
            if ($mi) {
                [void]$mi.Invoke($notify, $null)
            } else {
                $menu.Show([System.Windows.Forms.Cursor]::Position)
            }
        } catch {}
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
    if ($script:downloadWebClient) {
        try { $script:downloadWebClient.CancelAsync(); $script:downloadWebClient.Dispose() } catch {}
    }
    $notify.Visible = $false
    $notify.Dispose()
    [System.Windows.Forms.Application]::Exit()
})

function Update-TrayState {
    param([bool]$ManualCheck = $false)

    Check-DownloadProgress
    Check-CorporatePopupMessages

    $curVer = Get-InstalledAgentVersion
    $verLabel = if ($curVer) { "v$curVer" } else { "" }
    $agentProc = Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue

    # Dispara alerta "SonarGrid atualizado com sucesso!" caso um upgrade silencioso tenha acabado de concluir
    Check-UpdateCompletedNotification -CurVer $curVer

    if (Test-Path $StatusPath) {
        try {
            $st = Get-Content -Path $StatusPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($st.server_url) { $script:serverUrl = ([string]$st.server_url).Trim().TrimEnd("/") }
            if ($st.host_id) { $script:hostId = ([string]$st.host_id).Trim() }
            $script:helpdeskEnabled = [bool]($st.helpdesk_enabled)
            $script:productivityEnabled = [bool]($st.productivity_enabled)
        } catch {}
    }
    $itemTicket.Visible = $script:helpdeskEnabled
    Check-TicketReplyAlerts
    Update-ProductivitySample

    if ($agentProc) {
        $itemStatus.Text = "SonarGrid Agent $verLabel - Online".Trim()
        $itemStatus.Enabled = $false
    } else {
        $itemStatus.Text = "SonarGrid Agent $verLabel - Parado (clique p/ iniciar)".Trim()
        $itemStatus.Enabled = $true
    }

    # Se uma atualizacao silenciosa esta em andamento, detecta falha se a flag foi consumida e o MSI nao encerrou a bandeja em 30s (ou 120s no total)
    if ($script:isInstalling) {
        if ($curVer -and (-not (Is-VersionNewer $script:pendingVersion $curVer))) {
            $script:isInstalling = $false
            $script:flagConsumedAt = [DateTime]::MinValue
            $script:lastUpdateFailed = $false
            $script:failedVersion = ""
        } else {
            if ((-not (Test-Path $ApplyFlagPath)) -and ($script:flagConsumedAt -eq [DateTime]::MinValue)) {
                $script:flagConsumedAt = [DateTime]::UtcNow
            }
            $consumedElapsed = if ($script:flagConsumedAt -ne [DateTime]::MinValue) {
                ([DateTime]::UtcNow - $script:flagConsumedAt).TotalSeconds
            } else {
                0
            }
            $totalElapsed = ([DateTime]::UtcNow - $script:installStartedAt).TotalSeconds
            if (($consumedElapsed -ge 30) -or ($totalElapsed -ge 120)) {
                Set-UpdateFailedState -TargetVer $script:pendingVersion -Reason "Timeout"
                return
            }
            Update-DownloadMenuItem
            return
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
                if ($script:failedVersion -and ($script:failedVersion -ne $ver)) {
                    $script:lastUpdateFailed = $false
                    $script:failedVersion = ""
                }
                if ($script:lastUpdateFailed -and ($script:failedVersion -eq $ver)) {
                    $itemUpdate.Text = "Tentar atualizar novamente (v${ver})"
                    $itemUpdate.Enabled = $true
                    Update-DownloadMenuItem
                    Set-TrayTooltip "SonarGrid - Falha no update (clique p/ baixar)"
                    return
                }
                $itemUpdate.Text = "Atualizar para v${ver} agora"
                $itemUpdate.Enabled = $true
                Update-DownloadMenuItem
                Set-TrayTooltip "SonarGrid - Atualizacao v${ver} disponivel!"
                if ($script:lastNotifiedVersion -ne $ver) {
                    $script:lastNotifiedVersion = $ver
                    $script:balloonAction = "apply_update"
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
        if ($script:failedVersion -and ($script:failedVersion -ne $ver)) {
            $script:lastUpdateFailed = $false
            $script:failedVersion = ""
        }
        if ($script:lastUpdateFailed -and ($script:failedVersion -eq $ver)) {
            $itemUpdate.Text = "Tentar atualizar novamente (v${ver})"
            $itemUpdate.Enabled = $true
            Update-DownloadMenuItem
            Set-TrayTooltip "SonarGrid - Falha no update (clique p/ baixar)"
            return
        }
        $itemUpdate.Text = "Atualizar para v${ver} agora"
        $itemUpdate.Enabled = $true
        Update-DownloadMenuItem
        Set-TrayTooltip "SonarGrid - Atualizacao v${ver} disponivel!"
        if ($script:lastNotifiedVersion -ne $ver) {
            $script:lastNotifiedVersion = $ver
            $script:balloonAction = "apply_update"
            $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
            $notify.BalloonTipTitle = "Atualizacao SonarGrid v${ver} disponivel"
            $notify.BalloonTipText = "Clique aqui ou no menu da bandeja para atualizar silenciosamente."
            $notify.ShowBalloonTip(10000)
        }
        return
    }

    $script:pendingVersion = ""
    $script:lastUpdateFailed = $false
    $script:failedVersion = ""
    $script:flagConsumedAt = [DateTime]::MinValue
    $itemUpdate.Text = if ($curVer) { "Agente atualizado (v${curVer})" } else { "Agente atualizado" }
    $itemUpdate.Enabled = $false
    Update-DownloadMenuItem
    $tipOk = if ($agentProc) { "SonarGrid Agent $verLabel - Online" } else { "SonarGrid Agent $verLabel - Parado" }
    Set-TrayTooltip $tipOk

    if ($ManualCheck) {
        $script:balloonAction = ""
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
