<#
.SYNOPSIS
  Icone de bandeja (System Tray) do SonarGrid Agent no Windows.
  - Carrega sonargrid.ico em memoria (nunca trava o arquivo em disco durante upgrades MSI).
  - Verifica se sonargrid-agent.exe esta realmente ativo e mostra a versao real do executavel.
  - Consulta /api/agent/latest diretamente a cada 60s e permite atualizar em 1 clique mesmo se o agente estiver parado.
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
            if ($st.version) { return [string]$st.version }
        } catch {}
    }
    return ""
}

function Trigger-ApplyUpdate {
    if (-not $script:pendingVersion) { return }
    $targetVer = $script:pendingVersion
    $agentProc = Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue

    # Caminho 1: MSI ja baixado pelo agente SYSTEM ativo -> aplica sem UAC via flag
    if ($agentProc -and (Test-Path $UpdateReadyPath)) {
        try {
            $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::WriteAllText($ApplyFlagPath, $targetVer, $utf8NoBom)
            $itemUpdate.Enabled = $false
            $itemUpdate.Text = "Instalando v$targetVer..."
            $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
            $notify.BalloonTipTitle = "SonarGrid Agent"
            $notify.BalloonTipText = "Aplicando atualizacao v$targetVer automaticamente..."
            $notify.ShowBalloonTip(5000)
            return
        } catch {}
    }

    # Caminho 2: Baixa o MSI diretamente e executa msiexec /passive (funciona mesmo com agente parado!)
    $downloadUrl = if ($script:remoteMsiUrl) { $script:remoteMsiUrl } else { "$($script:serverUrl)/download/SonarGridAgent.msi" }
    $tmpMsi = Join-Path $env:TEMP "SonarGridAgent-$targetVer.msi"
    try {
        $itemUpdate.Enabled = $false
        $itemUpdate.Text = "Baixando v$targetVer..."
        $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
        $notify.BalloonTipTitle = "SonarGrid Agent"
        $notify.BalloonTipText = "Baixando instalador v$targetVer..."
        $notify.ShowBalloonTip(4000)
        Invoke-WebRequest -Uri $downloadUrl -OutFile $tmpMsi -UseBasicParsing -TimeoutSec 120
        Start-Process -FilePath "msiexec.exe" -ArgumentList "/i `"$tmpMsi`" /passive /norestart"
    } catch {
        $itemUpdate.Enabled = $true
        $itemUpdate.Text = "Tentar atualizar para v$targetVer novamente"
        $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Warning
        $notify.BalloonTipTitle = "SonarGrid Agent"
        $notify.BalloonTipText = "Falha ao baixar v${targetVer}: $($_.Exception.Message)"
        $notify.ShowBalloonTip(6000)
    }
}

$itemUpdate.add_Click({ Trigger-ApplyUpdate })
$itemStatus.add_Click({
    if (-not (Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue)) {
        try { & schtasks.exe /Run /TN "SonarGridAgent" 2>&1 | Out-Null } catch {}
    }
})
$notify.add_BalloonTipClicked({
    if ($script:pendingVersion) { Trigger-ApplyUpdate }
})
$notify.add_DoubleClick({
    if ($script:pendingVersion) {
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
    $curVer = Get-InstalledAgentVersion
    $verLabel = if ($curVer) { "v$curVer" } else { "" }
    $agentProc = Get-Process -Name "sonargrid-agent" -ErrorAction SilentlyContinue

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

    # Consulta /api/agent/latest diretamente a cada 60 segundos
    $now = [DateTime]::UtcNow
    if (($now - $script:lastRemoteCheck).TotalSeconds -ge 60) {
        $script:lastRemoteCheck = $now
        try {
            $rel = Invoke-RestMethod -Uri "$($script:serverUrl)/api/agent/latest" -TimeoutSec 6 -UseBasicParsing
            if ($rel.version) {
                $script:remoteVersion = ([string]$rel.version).Trim().TrimStart('v', 'V')
                $script:remoteMsiUrl = if ($rel.msi_versioned_url) { [string]$rel.msi_versioned_url } else { [string]$rel.msi_url }
            }
        } catch {}
    }

    # 1) Verifica se o agente SYSTEM ja baixou update_ready.json
    if (Test-Path $UpdateReadyPath) {
        try {
            $upd = Get-Content -Path $UpdateReadyPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $ver = ([string]$upd.version).Trim()
            if ((Is-VersionNewer $ver $curVer) -and (Test-Path ([string]$upd.msi_path))) {
                $script:pendingVersion = $ver
                $itemUpdate.Text = "Atualizar para v$ver agora"
                $itemUpdate.Enabled = $true
                $tip = "SonarGrid - Atualizacao v$ver pronta!"
                $notify.Text = $tip.Substring(0, [Math]::Min(63, $tip.Length))
                if ($script:lastNotifiedVersion -ne $ver) {
                    $script:lastNotifiedVersion = $ver
                    $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
                    $notify.BalloonTipTitle = "Atualizacao SonarGrid v$ver pronta"
                    $notify.BalloonTipText = "Clique aqui para aplicar a atualizacao v$ver agora."
                    $notify.ShowBalloonTip(8000)
                }
                return
            }
        } catch {}
    }

    # 2) Verifica se o servidor tem versao mais nova mesmo sem update_ready.json
    if (Is-VersionNewer $script:remoteVersion $curVer) {
        $ver = $script:remoteVersion
        $script:pendingVersion = $ver
        $itemUpdate.Text = "Atualizar para v$ver agora"
        $itemUpdate.Enabled = $true
        $tip = "SonarGrid - Nova v$ver disponivel"
        $notify.Text = $tip.Substring(0, [Math]::Min(63, $tip.Length))
        if ($script:lastNotifiedVersion -ne $ver) {
            $script:lastNotifiedVersion = $ver
            $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
            $notify.BalloonTipTitle = "Nova versao SonarGrid v$ver"
            $notify.BalloonTipText = "Clique aqui para atualizar o agente para v$ver."
            $notify.ShowBalloonTip(8000)
        }
        return
    }

    $script:pendingVersion = ""
    $itemUpdate.Text = if ($curVer) { "Agente atualizado (v$curVer)" } else { "Agente atualizado" }
    $itemUpdate.Enabled = $false
    $tipOk = if ($agentProc) { "SonarGrid Agent $verLabel - Online" } else { "SonarGrid Agent $verLabel - Parado" }
    $notify.Text = $tipOk.Substring(0, [Math]::Min(63, $tipOk.Length))
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 10000
$timer.add_Tick({ Update-TrayState })
$timer.Start()

Update-TrayState
[System.Windows.Forms.Application]::Run()

if ($mutex) {
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
