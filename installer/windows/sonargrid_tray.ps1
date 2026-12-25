<#
.SYNOPSIS
  Icone de bandeja (System Tray) do SonarGrid Agent no Windows.
  Monitora atualizacoes baixadas pelo agente SYSTEM em C:\ProgramData\SonarGridAgent\update_ready.json,
  dispara notificacao na bandeja e permite aplicar a atualizacao com 1 clique (sem UAC).
#>
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# Evita instancias duplicadas na sessao do usuario
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\SonarGridAgentTray", [ref]$createdNew)
if (-not $createdNew) {
    exit 0
}

$DataDir = Join-Path $env:ProgramData "SonarGridAgent"
$UpdateReadyPath = Join-Path $DataDir "update_ready.json"
$ApplyFlagPath = Join-Path $DataDir "apply_update.flag"
$StatusPath = Join-Path $DataDir "agent_status.json"
$LogPath = Join-Path $DataDir "agent.log"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$IconPath = Join-Path $ScriptDir "sonargrid.ico"

$notify = New-Object System.Windows.Forms.NotifyIcon
if (Test-Path $IconPath) {
    try {
        $notify.Icon = New-Object System.Drawing.Icon($IconPath)
    } catch {
        $notify.Icon = [System.Drawing.SystemIcons]::Information
    }
} else {
    $notify.Icon = [System.Drawing.SystemIcons]::Information
}
$notify.Text = "SonarGrid Agent - Ativo"
$notify.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$itemStatus = New-Object System.Windows.Forms.ToolStripMenuItem("SonarGrid Agent - Verificando...")
$itemStatus.Enabled = $false
[void]$menu.Items.Add($itemStatus)

$itemUpdate = New-Object System.Windows.Forms.ToolStripMenuItem("Nenhuma atualizacao disponivel")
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
$script:serverUrl = "https://sonargrid-agent.vercel.app"

function Trigger-ApplyUpdate {
    if (-not $script:pendingVersion) { return }
    try {
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($ApplyFlagPath, $script:pendingVersion, $utf8NoBom)
        $itemUpdate.Enabled = $false
        $itemUpdate.Text = "Aplicando atualizacao v$($script:pendingVersion)..."
        $notify.Text = "SonarGrid - Atualizando para v$($script:pendingVersion)"
        $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
        $notify.BalloonTipTitle = "SonarGrid Agent"
        $notify.BalloonTipText = "Aplicando atualizacao v$($script:pendingVersion). O agente reiniciara automaticamente."
        $notify.ShowBalloonTip(6000)
    } catch {
        $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Warning
        $notify.BalloonTipTitle = "SonarGrid Agent"
        $notify.BalloonTipText = "Nao foi possivel iniciar a atualizacao agora."
        $notify.ShowBalloonTip(6000)
    }
}

$itemUpdate.add_Click({ Trigger-ApplyUpdate })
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
    # 1) Atualiza versao atual e URL do painel a partir de agent_status.json
    if (Test-Path $StatusPath) {
        try {
            $st = Get-Content -Path $StatusPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($st.server_url) { $script:serverUrl = [string]$st.server_url }
            $curVer = if ($st.version) { "v$($st.version)" } else { "Ativo" }
            $itemStatus.Text = "SonarGrid Agent $curVer - Monitorando"
            if (-not $script:pendingVersion) {
                $tip = "SonarGrid Agent $curVer"
                $notify.Text = $tip.Substring(0, [Math]::Min(63, $tip.Length))
            }
        } catch {}
    }

    # 2) Verifica se ha atualizacao baixada e pronta para aplicar
    if (Test-Path $UpdateReadyPath) {
        try {
            $upd = Get-Content -Path $UpdateReadyPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $ver = [string]$upd.version
            if ($ver -and (Test-Path ([string]$upd.msi_path))) {
                $script:pendingVersion = $ver
                if (-not (Test-Path $ApplyFlagPath)) {
                    $itemUpdate.Text = "Atualizar para v$ver agora"
                    $itemUpdate.Enabled = $true
                    $tip = "SonarGrid - Atualizacao v$ver pronta!"
                    $notify.Text = $tip.Substring(0, [Math]::Min(63, $tip.Length))
                }
                if ($script:lastNotifiedVersion -ne $ver) {
                    $script:lastNotifiedVersion = $ver
                    $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
                    $notify.BalloonTipTitle = "Atualizacao SonarGrid v$ver pronta"
                    $notify.BalloonTipText = "O instalador ja foi baixado. Clique aqui ou no icone da bandeja para atualizar."
                    $notify.ShowBalloonTip(10000)
                }
                return
            }
        } catch {}
    }

    # Sem atualizacao pendente
    $script:pendingVersion = ""
    $itemUpdate.Text = "Agente atualizado"
    $itemUpdate.Enabled = $false
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 8000
$timer.add_Tick({ Update-TrayState })
$timer.Start()

Update-TrayState
[System.Windows.Forms.Application]::Run()

if ($mutex) {
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
