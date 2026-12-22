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
$BuildDir = Join-Path $ScriptDir "build"
$DistDir = Join-Path $ScriptDir "dist"

New-Item -ItemType Directory -Force -Path $BuildDir, $DistDir | Out-Null

Write-Host "[1/3] Instalando dependencias de build (pyinstaller, psutil)..." -ForegroundColor Cyan
python -m pip install --upgrade pip pyinstaller psutil

Write-Host "[2/3] Compilando sonargrid-agent.exe com PyInstaller..." -ForegroundColor Cyan
python -m PyInstaller `
    --onefile `
    --noconsole `
    --clean `
    --name "sonargrid-agent" `
    --distpath $DistDir `
    --workpath (Join-Path $BuildDir "pyinstaller") `
    --specpath $BuildDir `
    $AgentScript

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

& $Candle.Source -nologo -arch x64 -dDistDir="$DistDir" -dSourceDir="$ScriptDir" -ext WixUtilExtension -out $WixObj $WxsFile
if ($LASTEXITCODE -ne 0) { throw "candle.exe falhou com codigo $LASTEXITCODE" }

& $Light.Source -nologo -ext WixUIExtension -ext WixUtilExtension -out $MsiOut $WixObj
if ($LASTEXITCODE -ne 0) { throw "light.exe falhou com codigo $LASTEXITCODE" }

Write-Host "MSI gerado com sucesso em: $MsiOut" -ForegroundColor Green
