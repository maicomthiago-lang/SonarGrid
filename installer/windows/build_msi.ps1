<#
.SYNOPSIS
  Compila o SonarGrid Agent (.exe via PyInstaller) e gera o instalador SonarGridAgent.msi (via WiX Toolset v3).
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\installer\windows\build_msi.ps1
#>
$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Resolve-Path (Join-Path $ScriptDir "..\..")
$AgentScript = Join-Path $RepoRoot "agent\agent.py"
$AssetsDir = Join-Path $ScriptDir "assets"
$IconFile = Join-Path $AssetsDir "sonargrid.ico"
$BuildDir = Join-Path $ScriptDir "build"
$DistDir = Join-Path $ScriptDir "dist"

New-Item -ItemType Directory -Force -Path $BuildDir, $DistDir | Out-Null

Write-Host "[1/3] Instalando dependencias de build (pyinstaller, psutil)..." -ForegroundColor Cyan
python -m pip install --upgrade pip pyinstaller psutil

Write-Host "[2/3] Compilando sonargrid-agent.exe com PyInstaller..." -ForegroundColor Cyan
$PyInstallerArgs = @(
    "-m", "PyInstaller",
    "--onefile",
    "--noconsole",
    "--clean",
    "--name", "sonargrid-agent",
    "--distpath", $DistDir,
    "--workpath", (Join-Path $BuildDir "pyinstaller"),
    "--specpath", $BuildDir
)
if (Test-Path $IconFile) {
    $PyInstallerArgs += @("--icon", $IconFile)
}
$PyInstallerArgs += $AgentScript
python @PyInstallerArgs

if (-not (Test-Path (Join-Path $DistDir "sonargrid-agent.exe"))) {
    throw "Falha ao gerar sonargrid-agent.exe"
}

Write-Host "[3/3] Gerando SonarGridAgent.msi com WiX Toolset..." -ForegroundColor Cyan
$Candle = Get-Command candle.exe -ErrorAction SilentlyContinue
$Light = Get-Command light.exe -ErrorAction SilentlyContinue
if (-not $Candle -or -not $Light) {
    $WixBin = "C:\Program Files (x86)\WiX Toolset v3.11\bin"
    if (Test-Path (Join-Path $WixBin "candle.exe")) {
        $Candle = Get-Command (Join-Path $WixBin "candle.exe")
        $Light = Get-Command (Join-Path $WixBin "light.exe")
    } else {
        throw "WiX Toolset v3 nao encontrado. Instale com: choco install wixtoolset -y"
    }
}

$WxsFile = Join-Path $ScriptDir "SonarGridAgent.wxs"
$WixObj = Join-Path $BuildDir "SonarGridAgent.wixobj"
$MsiOut = Join-Path $DistDir "SonarGridAgent.msi"

$ServerUrlDefault = if ($env:SONARGRID_SERVER_URL) { $env:SONARGRID_SERVER_URL.Trim().TrimEnd('/') } else { "https://seu-servidor.sonargrid.app" }
$AgentTokenDefault = if ($env:SONARGRID_AGENT_TOKEN) { $env:SONARGRID_AGENT_TOKEN.Trim() } else { "" }
$GroupNameDefault = if ($env:SONARGRID_WIN_GROUP_NAME) { $env:SONARGRID_WIN_GROUP_NAME.Trim() } else { "Geral" }
$ScanLocalDefault = if ($env:SONARGRID_SCAN_LOCAL) { $env:SONARGRID_SCAN_LOCAL.Trim().ToLower() } else { "true" }

$CandleArgs = @(
    "-nologo",
    "-arch", "x64",
    "-dDistDir=$DistDir",
    "-dSourceDir=$ScriptDir",
    "-dAssetsDir=$AssetsDir",
    "-dDefaultServerUrl=$ServerUrlDefault",
    "-dDefaultGroupName=$GroupNameDefault",
    "-dDefaultScanLocal=$ScanLocalDefault"
)
if ($AgentTokenDefault) {
    $CandleArgs += "-dDefaultAgentToken=$AgentTokenDefault"
    Write-Host "Pre-configuracao embutida no MSI: server=$ServerUrlDefault, group=$GroupNameDefault, scan_local=$ScanLocalDefault, token=CONFIGURADO" -ForegroundColor Green
} else {
    Write-Host "AVISO: SONARGRID_AGENT_TOKEN nao definido; o MSI sera gerado sem token embutido." -ForegroundColor Yellow
}
$CandleArgs += @("-ext", "WixUtilExtension", "-out", $WixObj, $WxsFile)

& $Candle.Source @CandleArgs
if ($LASTEXITCODE -ne 0) { throw "candle.exe falhou com codigo $LASTEXITCODE" }

& $Light.Source -nologo -ext WixUIExtension -ext WixUtilExtension -out $MsiOut $WixObj
if ($LASTEXITCODE -ne 0) { throw "light.exe falhou com codigo $LASTEXITCODE" }

Write-Host "MSI gerado com sucesso em: $MsiOut" -ForegroundColor Green
