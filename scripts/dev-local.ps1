param([switch]$ServicesOnly)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$mutex = $null
$ownsMutex = $false

function Read-LocalJson([string]$Uri) {
    try { return Invoke-RestMethod -Uri $Uri -TimeoutSec 2 } catch { return $null }
}

function Test-LocalPort([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $connection = $client.ConnectAsync('127.0.0.1', $Port)
        return ($connection.Wait(500) -and $client.Connected)
    } catch { return $false } finally { $client.Dispose() }
}

function Wait-LocalService([string]$Name, [string]$Uri) {
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        $result = Read-LocalJson $Uri
        if ($null -ne $result) { return $result }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "$Name did not become ready. Check logs in .local-models/launcher/."
}

function Start-LocalService([string]$Name, [string]$Executable, [string[]]$Arguments) {
    $logRoot = Join-Path $projectRoot '.local-models/launcher'
    New-Item -ItemType Directory -Force -Path $logRoot | Out-Null
    $stamp = [Guid]::NewGuid().ToString('N')
    Start-Process -FilePath $Executable -ArgumentList $Arguments -WorkingDirectory $projectRoot -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $logRoot "$Name-$stamp.stdout.log") `
        -RedirectStandardError (Join-Path $logRoot "$Name-$stamp.stderr.log") | Out-Null
    Write-Host "Started $Name in the background."
}

Push-Location $projectRoot
try {
    # Serialize startup and prevent a second launcher while this app is open.
    $hash = [System.Security.Cryptography.SHA256]::Create()
    try { $identity = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($projectRoot.ToLowerInvariant()))).Replace('-', '') }
    finally { $hash.Dispose() }
    $mutex = New-Object System.Threading.Mutex($false, "Local\PonyWhisper-Dev-$identity")
    try { $ownsMutex = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (-not $ownsMutex) { throw 'The local launcher is already running for this repository.' }

    $ollama = Read-LocalJson 'http://127.0.0.1:11434/api/tags'
    if ($null -eq $ollama) {
        if (-not (Test-LocalPort 11434)) {
            $command = Get-Command ollama -ErrorAction SilentlyContinue
            if (-not $command) { throw 'Ollama is not installed or is not on PATH. Install Ollama and retry.' }
            Start-LocalService 'ollama' $command.Source @('serve')
        }
        $ollama = Wait-LocalService 'Ollama' 'http://127.0.0.1:11434/api/tags'
    } else { Write-Host 'Reusing Ollama on port 11434.' }
    if ($null -eq $ollama.models) { throw 'Port 11434 is not serving the expected Ollama API.' }
    $modelName = 'qwen3.5:4b-q4_K_M'
    if (-not @($ollama.models | Where-Object { $_.name -eq $modelName -or $_.model -eq $modelName }).Count) {
        throw "The Ollama model is missing. Run: ollama pull $modelName"
    }
    $details = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/show' -Method Post -ContentType 'application/json' -Body (@{model=$modelName} | ConvertTo-Json) -TimeoutSec 10
    if ($details.remote_host -or $details.remote_model) { throw 'The selected Ollama model is cloud-backed. Install the local Qwen preset.' }

    $whisper = Read-LocalJson 'http://127.0.0.1:8178/health'
    if ($null -eq $whisper) {
        if (-not (Test-LocalPort 8178)) {
            $python = Join-Path $projectRoot '.venv-whisper/Scripts/python.exe'
            if (-not (Test-Path -LiteralPath $python)) { throw 'Whisper environment is missing. Run: npm run local:whisper:setup' }
            $server = Join-Path $projectRoot 'scripts/local-whisper/server.py'
            Start-LocalService 'whisper' $python @(('"' + $server + '"'), '--offline')
        }
        $whisper = Wait-LocalService 'Whisper' 'http://127.0.0.1:8178/health'
    } else { Write-Host 'Reusing Whisper on port 8178.' }
    if ($whisper.status -ne 'ready' -or $whisper.model -ne 'small') {
        throw 'Port 8178 must serve Whisper with the small model. Stop the conflicting service and retry.'
    }
    Write-Host 'Local models are ready. Services remain running after the app closes.'
    if (-not $ServicesOnly) {
        if (-not (Test-Path -LiteralPath 'build/windows-loopback.exe')) { throw 'Windows audio helper is missing. Run: npm run build:windows-helper' }
        & npm.cmd run dev
        if ($LASTEXITCODE -ne 0) { throw "Application exited with code $LASTEXITCODE." }
    }
} catch {
    Write-Host ("Local startup failed: " + $_.Exception.Message) -ForegroundColor Red
    exit 1
} finally {
    if ($ownsMutex) { $mutex.ReleaseMutex() }
    if ($null -ne $mutex) { $mutex.Dispose() }
    Pop-Location
}
