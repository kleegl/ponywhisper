$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$pythonPath = Join-Path $projectRoot '.venv-whisper\Scripts\python.exe'

Push-Location $projectRoot
try {
    if (-not (Test-Path -LiteralPath $pythonPath)) {
        & py -3.11 -m venv .venv-whisper
        if ($LASTEXITCODE -ne 0) { throw 'Install Python 3.11, then retry local:whisper:setup.' }
    }
    & $pythonPath -m pip install -r scripts/local-whisper/requirements.txt
    if ($LASTEXITCODE -ne 0) { throw 'Whisper dependency installation failed.' }
    Write-Host 'Whisper dependencies are ready. Run npm run local:whisper to load the small model.'
} finally {
    Pop-Location
}
