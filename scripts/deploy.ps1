[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('deploy', 'status', 'worker')]
    [string]$Action,

    [ValidatePattern('^[0-9a-f]{32}$')]
    [string]$RunId
)

if ($Action -eq 'deploy') {
    $RunId = [guid]::NewGuid().ToString('N')
}
elseif (-not $RunId) {
    throw "Pass -RunId to $Action."
}

$runDirectory = Join-Path (Join-Path ([IO.Path]::GetTempPath()) 'compta-immo-deploy') $RunId
$recordPath = Join-Path $runDirectory 'run.json'
$outputPath = Join-Path $runDirectory 'output.log'

function Write-RunRecord($Run) {
    $tempPath = "$recordPath.tmp"
    [IO.File]::WriteAllText($tempPath, ($Run | ConvertTo-Json))
    if ([IO.File]::Exists($recordPath)) {
        [IO.File]::Replace($tempPath, $recordPath, [NullString]::Value)
    }
    else {
        [IO.File]::Move($tempPath, $recordPath)
    }
}

function Read-RunRecord {
    $stream = [IO.File]::Open($recordPath, 'Open', 'Read', 'ReadWrite, Delete')
    $reader = [IO.StreamReader]::new($stream)
    try { $reader.ReadToEnd() | ConvertFrom-Json -ErrorAction Stop }
    finally { $reader.Dispose() }
}

function Get-RunProcess($Run) {
    if ($Run.status -ne 'running') { return }
    $process = Get-Process -Id $Run.pid -ErrorAction SilentlyContinue
    if ($process -and $process.StartTime.ToUniversalTime() -eq ([datetimeoffset]$Run.startedAt).UtcDateTime) {
        $process
    }
}

if ($Action -eq 'deploy') {
    [void][IO.Directory]::CreateDirectory($runDirectory)
    $run = [pscustomobject]@{
        runId = $RunId
        task = 'deploy'
        pid = $null
        startedAt = [datetime]::UtcNow.ToString('o')
        outputPath = $outputPath
        exitCode = $null
        status = 'running'
    }
    try {
        $windowsPowerShell = Get-Command powershell.exe -CommandType Application -ErrorAction Stop
        $workerArgs = "-NoLogo -NonInteractive -File `"$PSCommandPath`" worker -RunId $RunId"
        $process = Start-Process -FilePath $windowsPowerShell.Source -ArgumentList $workerArgs `
            -WindowStyle Hidden -RedirectStandardOutput $outputPath `
            -RedirectStandardError (Join-Path $runDirectory 'worker-error.log') -PassThru -ErrorAction Stop
        $run.pid = $process.Id
        $run.startedAt = $process.StartTime.ToUniversalTime().ToString('o')
    }
    catch {
        $run.status = 'failed'
        $run.exitCode = 1
        $_.Exception.Message | Out-File -LiteralPath $outputPath -Append
    }
    Write-RunRecord $run
    return $run
}

if ($Action -eq 'status') {
    if (-not [IO.File]::Exists($recordPath)) { throw "No deployment run record at $recordPath." }
    $run = Read-RunRecord
    if ($run.status -eq 'running' -and -not (Get-RunProcess $run)) {
        $run = Read-RunRecord
        if ($run.status -eq 'running') { $run.status = 'interrupted' }
    }
    return $run
}

for ($attempt = 0; $attempt -lt 50 -and -not [IO.File]::Exists($recordPath); $attempt++) {
    Start-Sleep -Milliseconds 100
}
if (-not [IO.File]::Exists($recordPath)) { throw "No deployment run record at $recordPath." }
$run = Read-RunRecord
for ($attempt = 0; $attempt -lt 50 -and $run.pid -ne $PID; $attempt++) {
    Start-Sleep -Milliseconds 100
    $run = Read-RunRecord
}
if ($run.pid -ne $PID -or $run.status -ne 'running') {
    throw "Deployment worker was not assigned to run $RunId."
}

$ErrorActionPreference = 'Continue'
$exitCode = 1
try {
    $ssh = Get-Command ssh.exe -CommandType Application -ErrorAction Stop
    $remoteCommand = 'cd /opt/compta-immo-app && test "$(git branch --show-current)" = main && test -z "$(git status --porcelain)" && git pull --ff-only origin main && bash scripts/deploy-host.sh'
    '[{0:yyyy-MM-dd HH:mm:ss zzz}] Starting deployment on CT 106 through compta-immo.elf-achernar.ts.net' -f [datetimeoffset]::Now
    & $ssh.Source -o BatchMode=yes -o ConnectTimeout=8 root@compta-immo.elf-achernar.ts.net $remoteCommand 2>&1 |
        ForEach-Object { $_.ToString() }
    $exitCode = $LASTEXITCODE
}
catch {
    $_.Exception.Message
    $exitCode = 1
}
finally {
    $run.exitCode = $exitCode
    $run.status = if ($exitCode -eq 0) { 'succeeded' } else { 'failed' }
    Write-RunRecord $run
}
exit $exitCode
