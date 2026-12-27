<#
.SYNOPSIS
  Compila o SonarGrid Agent (--onedir via PyInstaller com metadados PE VersionInfo, sem auto-extracao em %TEMP%)
  e gera o instalador SonarGridAgent.msi (via WiX Toolset v3), com suporte automatico a assinatura Authenticode (SignTool).
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\installer\windows\build_msi.ps1
#>
$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Resolve-Path (Join-Path $ScriptDir "..\..")
$AgentScript = Join-Path $RepoRoot "agent\agent.py"
$AssetsDir = Join-Path $ScriptDir "assets"
$IconFile = Join-Path $AssetsDir "sonargrid.ico"
$VersionInfoFile = Join-Path $ScriptDir "file_version_info.txt"
$BuildDir = Join-Path $ScriptDir "build"
$DistDir = Join-Path $ScriptDir "dist"
$StageDir = Join-Path $DistDir "sonargrid-agent"

if (Test-Path $StageDir) {
    Remove-Item -Recurse -Force $StageDir
}
New-Item -ItemType Directory -Force -Path $BuildDir, $DistDir | Out-Null

function Invoke-AuthenticodeSign {
    param([Parameter(Mandatory=$true)][string]$TargetPath)
    if (-not $env:WINDOWS_CERT_PFX_B64) { return }
    $SignTool = Get-Command signtool.exe -ErrorAction SilentlyContinue
    if (-not $SignTool) {
        $SdkSignTools = Get-ChildItem -Path "${env:ProgramFiles(x86)}\Windows Kits\10\bin" -Filter "signtool.exe" -Recurse -ErrorAction SilentlyContinue |
            Where-Object { $_.FullName -match "\\x64\\signtool\.exe$" } |
            Sort-Object FullName -Descending
        if ($SdkSignTools) { $SignTool = Get-Command $SdkSignTools[0].FullName }
    }
    if (-not $SignTool) {
        Write-Host "AVISO: signtool.exe nao encontrado; pulando assinatura Authenticode." -ForegroundColor Yellow
        return
    }
    $PfxPath = Join-Path $BuildDir "codesign_temp.pfx"
    try {
        [System.IO.File]::WriteAllBytes($PfxPath, [System.Convert]::FromBase64String($env:WINDOWS_CERT_PFX_B64.Trim()))
        $SignArgs = @("sign", "/f", $PfxPath, "/fd", "SHA256", "/tr", "http://timestamp.digicert.com", "/td", "SHA256", "/d", "SonarGrid Inventory Agent")
        if ($env:WINDOWS_CERT_PASSWORD) {
            $SignArgs += @("/p", $env:WINDOWS_CERT_PASSWORD)
        }
        $SignArgs += $TargetPath
        & $SignTool.Source @SignArgs
        if ($LASTEXITCODE -ne 0) {
            throw "signtool.exe falhou ao assinar $TargetPath (codigo $LASTEXITCODE)"
        }
        Write-Host "Assinatura Authenticode aplicada em: $TargetPath" -ForegroundColor Green
    } finally {
        if (Test-Path $PfxPath) { Remove-Item -Force $PfxPath -ErrorAction SilentlyContinue }
    }
}

Write-Host "[1/4] Instalando dependencias de build (pyinstaller, psutil)..." -ForegroundColor Cyan
python -m pip install --upgrade pip pyinstaller psutil

Write-Host "[2/4] Compilando sonargrid-agent (--onedir, sem extracao em TEMP e sem UPX)..." -ForegroundColor Cyan
$PyInstallerArgs = @(
    "-m", "PyInstaller",
    "--onedir",
    "--noconsole",
    "--noupx",
    "--clean",
    "--noconfirm",
    "--name", "sonargrid-agent",
    "--distpath", $DistDir,
    "--workpath", (Join-Path $BuildDir "pyinstaller"),
    "--specpath", $BuildDir
)
if (Test-Path $IconFile) {
    $PyInstallerArgs += @("--icon", $IconFile)
}
if (Test-Path $VersionInfoFile) {
    $PyInstallerArgs += @("--version-file", $VersionInfoFile)
}
$PyInstallerArgs += $AgentScript
python @PyInstallerArgs

$BuiltExe = Join-Path $StageDir "sonargrid-agent.exe"
if (-not (Test-Path $BuiltExe)) {
    throw "Falha ao gerar $BuiltExe"
}

Invoke-AuthenticodeSign -TargetPath $BuiltExe

Write-Host "[3/4] Coletando arvore de runtime com WiX heat.exe..." -ForegroundColor Cyan
$Heat = Get-Command heat.exe -ErrorAction SilentlyContinue
$Candle = Get-Command candle.exe -ErrorAction SilentlyContinue
$Light = Get-Command light.exe -ErrorAction SilentlyContinue
if (-not $Heat -or -not $Candle -or -not $Light) {
    $WixBin = "C:\Program Files (x86)\WiX Toolset v3.11\bin"
    if (Test-Path (Join-Path $WixBin "candle.exe")) {
        $Heat = Get-Command (Join-Path $WixBin "heat.exe")
        $Candle = Get-Command (Join-Path $WixBin "candle.exe")
        $Light = Get-Command (Join-Path $WixBin "light.exe")
    } else {
        throw "WiX Toolset v3 nao encontrado. Instale com: choco install wixtoolset -y"
    }
}

$HarvestWxs = Join-Path $BuildDir "HarvestedRuntime.wxs"
& $Heat.Source dir $StageDir -nologo -cg AgentRuntimeGroup -dr INSTALLFOLDER -srd -sreg -scom -ag -var var.StageDir -out $HarvestWxs
if ($LASTEXITCODE -ne 0) { throw "heat.exe falhou com codigo $LASTEXITCODE" }

Write-Host "[4/4] Gerando SonarGridAgent.msi com WiX Toolset..." -ForegroundColor Cyan
$WxsFile = Join-Path $ScriptDir "SonarGridAgent.wxs"
$WixObjMain = Join-Path $BuildDir "SonarGridAgent.wixobj"
$WixObjHarvest = Join-Path $BuildDir "HarvestedRuntime.wixobj"
$MsiOut = Join-Path $DistDir "SonarGridAgent.msi"

$ServerUrlDefault = if ($env:SONARGRID_SERVER_URL) { $env:SONARGRID_SERVER_URL.Trim().TrimEnd('/') } else { "https://seu-servidor.sonargrid.app" }
$AgentTokenDefault = if ($env:SONARGRID_AGENT_TOKEN) { $env:SONARGRID_AGENT_TOKEN.Trim() } else { "" }
$GroupNameDefault = if ($env:SONARGRID_WIN_GROUP_NAME) { $env:SONARGRID_WIN_GROUP_NAME.Trim() } else { "Geral" }
$ScanLocalDefault = if ($env:SONARGRID_SCAN_LOCAL) { $env:SONARGRID_SCAN_LOCAL.Trim().ToLower() } else { "true" }

$CommonDefines = @(
    "-nologo",
    "-arch", "x64",
    "-dStageDir=$StageDir",
    "-dDistDir=$DistDir",
    "-dSourceDir=$ScriptDir",
    "-dAssetsDir=$AssetsDir",
    "-dDefaultServerUrl=$ServerUrlDefault",
    "-dDefaultGroupName=$GroupNameDefault",
    "-dDefaultScanLocal=$ScanLocalDefault"
)
if ($AgentTokenDefault) {
    $CommonDefines += "-dDefaultAgentToken=$AgentTokenDefault"
    Write-Host "Pre-configuracao embutida no MSI: server=$ServerUrlDefault, group=$GroupNameDefault, scan_local=$ScanLocalDefault, token=CONFIGURADO" -ForegroundColor Green
} else {
    Write-Host "AVISO: SONARGRID_AGENT_TOKEN nao definido; o MSI sera gerado sem token embutido." -ForegroundColor Yellow
}

$CandleMainArgs = $CommonDefines + @("-ext", "WixUtilExtension", "-out", $WixObjMain, $WxsFile)
& $Candle.Source @CandleMainArgs
if ($LASTEXITCODE -ne 0) { throw "candle.exe (main) falhou com codigo $LASTEXITCODE" }

$CandleHarvestArgs = $CommonDefines + @("-out", $WixObjHarvest, $HarvestWxs)
& $Candle.Source @CandleHarvestArgs
if ($LASTEXITCODE -ne 0) { throw "candle.exe (harvest) falhou com codigo $LASTEXITCODE" }

& $Light.Source -nologo -ext WixUIExtension -ext WixUtilExtension -out $MsiOut $WixObjMain $WixObjHarvest
if ($LASTEXITCODE -ne 0) { throw "light.exe falhou com codigo $LASTEXITCODE" }

# Valida a tabela InstallExecuteSequence para garantir zero erro 2613 (nenhuma acao deferred entre InstallInitialize e RemoveExistingProducts)
try {
    $wi = New-Object -ComObject WindowsInstaller.Installer
    $db = $wi.GetType().InvokeMember("OpenDatabase", "InvokeMethod", $null, $wi, @($MsiOut, 0))
    $view = $db.GetType().InvokeMember("OpenView", "InvokeMethod", $null, $db, @("SELECT Action, Sequence FROM InstallExecuteSequence ORDER BY Sequence"))
    $view.GetType().InvokeMember("Execute", "InvokeMethod", $null, $view, $null) | Out-Null
    $seqs = @{}
    while ($true) {
        $rec = $view.GetType().InvokeMember("Fetch", "InvokeMethod", $null, $view, $null)
        if (-not $rec) { break }
        $act = $rec.GetType().InvokeMember("StringData", "GetProperty", $null, $rec, @(1))
        $seq = [int]$rec.GetType().InvokeMember("IntegerData", "GetProperty", $null, $rec, @(2))
        $seqs[$act] = $seq
    }
    Write-Host "Sequencia MSI validada: StopAllImmediate=$($seqs['StopAllImmediate']) InstallValidate=$($seqs['InstallValidate']) InstallInitialize=$($seqs['InstallInitialize']) RemoveExistingProducts=$($seqs['RemoveExistingProducts']) StopRunningAgent=$($seqs['StopRunningAgent']) RemoveFiles=$($seqs['RemoveFiles']) InstallFiles=$($seqs['InstallFiles']) ConfigureAgent=$($seqs['ConfigureAgent'])" -ForegroundColor Cyan
    if (-not ($seqs['InstallInitialize'] -lt $seqs['RemoveExistingProducts'] -and $seqs['RemoveExistingProducts'] -lt $seqs['StopRunningAgent'] -and $seqs['StopRunningAgent'] -lt $seqs['RemoveFiles'] -and $seqs['RemoveFiles'] -lt $seqs['InstallFiles'])) {
        throw "Sequencia invalida no MSI! RemoveExistingProducts deve vir logo apos InstallInitialize (sem acao deferred antes dele)."
    }
} catch {
    if ($_.Exception.Message -match "Sequencia invalida") { throw }
    Write-Host "Aviso ao inspecionar sequencia COM: $($_.Exception.Message)" -ForegroundColor Yellow
}

Invoke-AuthenticodeSign -TargetPath $MsiOut

Write-Host "MSI gerado com sucesso em: $MsiOut" -ForegroundColor Green
