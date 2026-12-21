[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('e2e', 'lint', 'build', 'all', 'dev', 'pdf-review', 'status', 'stop', 'worker')]
    [string]$Action,

    [ValidatePattern('^[0-9a-f]{32}$')]
    [string]$RunId
)

$launchActions = @('e2e', 'lint', 'build', 'all', 'dev', 'pdf-review')
if ($Action -in $launchActions) {
    $RunId = [guid]::NewGuid().ToString('N')
} elseif (-not $RunId) {
    throw "Pass -RunId to $Action."
}

$runDirectory = Join-Path (Join-Path ([IO.Path]::GetTempPath()) 'compta-immo-web') $RunId
$recordPath = Join-Path $runDirectory 'run.json'
$outputPath = Join-Path $runDirectory 'output.log'

function Write-RunRecord($Run) {
    # Publish only complete records so a status read can run alongside an update.
    $tempPath = "$recordPath.tmp"
    [IO.File]::WriteAllText($tempPath, ($Run | ConvertTo-Json))
    if ([IO.File]::Exists($recordPath)) {
        [IO.File]::Replace($tempPath, $recordPath, [NullString]::Value)
    } else {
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

if ($Action -in $launchActions) {
    [void][IO.Directory]::CreateDirectory($runDirectory)
    $run = [pscustomobject]@{
        runId = $RunId
        task = $Action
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
    } catch {
        $run.status = 'failed'
        $run.exitCode = 1
        $_.Exception.Message | Out-File -LiteralPath $outputPath -Append
    }
    Write-RunRecord $run
    return $run
}

if ($Action -eq 'worker') {
    # The launcher records the process identity after Start-Process returns.
    for ($attempt = 0; $attempt -lt 50 -and -not [IO.File]::Exists($recordPath); $attempt++) {
        Start-Sleep -Milliseconds 100
    }
}
if (-not [IO.File]::Exists($recordPath)) { throw "No run record at $recordPath." }
$run = Read-RunRecord

if ($Action -eq 'status') {
    if ($run.status -eq 'running' -and -not (Get-RunProcess $run)) {
        $run = Read-RunRecord
        if ($run.status -eq 'running') { $run.status = 'interrupted' }
    }
    return $run
}

if ($Action -eq 'stop') {
    if ($run.task -ne 'dev') { throw 'stop is available only for dev runs.' }
    $process = Get-RunProcess $run
    if (-not $process) { throw "Dev worker $RunId is no longer running." }
    # Keep a process handle alive so Windows cannot reuse the PID during taskkill.
    [void]$process.Handle
    & "$env:SystemRoot\System32\taskkill.exe" /PID $run.pid /T /F
    if ($LASTEXITCODE -ne 0 -or -not $process.WaitForExit(3000)) {
        throw "Could not stop the dev worker for $RunId."
    }
    $run = Read-RunRecord
    if ($run.status -eq 'running') {
        $run.status = 'stopped'
        Write-RunRecord $run
    }
    return $run
}

if ($run.pid -ne $PID -or $run.status -ne 'running') {
    throw "Run $RunId was not assigned to this process."
}

function Write-RunLog($Message) {
    '[{0:yyyy-MM-dd HH:mm:ss zzz}] {1}' -f [datetimeoffset]::Now, $Message
}

$ErrorActionPreference = 'Continue'
$exitCode = 1
try {
    Write-RunLog "Starting $($run.task)"
    Set-Location -LiteralPath (Join-Path $PSScriptRoot '..\web') -ErrorAction Stop
    if (-not (Test-Path -LiteralPath 'node_modules' -PathType Container)) {
        throw 'Missing web/node_modules. Install the project dependencies before running this task.'
    }

    if ($env:NVM_HOME) { $env:Path = "$env:NVM_HOME;$env:Path" }
    $nvm = Get-Command nvm.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $nvm) { throw 'NVM for Windows is unavailable. Check PATH and NVM_HOME.' }
    Write-RunLog 'nvm use 24.15.0'
    & $nvm.Source use 24.15.0 2>&1 | ForEach-Object { $_.ToString() }
    if ($LASTEXITCODE -ne 0) {
        $exitCode = $LASTEXITCODE
        throw 'NVM could not select Node 24.15.0.'
    }

    # nvm use deletes and recreates the link, and the new link can appear a few seconds later, or never when nvm lacks the right to create it.
    $nodeDirectory = $env:NVM_SYMLINK
    $deadline = [datetime]::UtcNow.AddSeconds(30)
    while ($nodeDirectory -and -not (Test-Path -LiteralPath (Join-Path $nodeDirectory 'node.exe')) -and [datetime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 500
    }
    $installed = if ($env:NVM_HOME) { Join-Path $env:NVM_HOME 'v24.15.0' }
    if ((-not $nodeDirectory -or -not (Test-Path -LiteralPath (Join-Path $nodeDirectory 'node.exe'))) -and $installed -and (Test-Path -LiteralPath (Join-Path $installed 'node.exe'))) {
        Write-RunLog "The NVM link is missing at '$($env:NVM_SYMLINK)'. Using the installed Node 24.15.0 directly. Run nvm use 24.15.0 in an administrator PowerShell to restore the link."
        $nodeDirectory = $installed
    }
    if ($nodeDirectory) { $env:Path = "$nodeDirectory;$env:Path" }
    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $npm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $node -or -not $npm) { throw 'Node or npm is unavailable after nvm use. Check NVM_SYMLINK.' }
    $nodeVersion = & $node.Source --version
    if ($LASTEXITCODE -ne 0 -or $nodeVersion -ne 'v24.15.0') {
        throw "Expected Node v24.15.0, found '$nodeVersion'."
    }
    $npmVersion = & $npm.Source --version
    if ($LASTEXITCODE -ne 0 -or -not $npmVersion) { throw 'Could not read the npm version.' }
    Write-RunLog "Node $nodeVersion, npm $npmVersion"

    $steps = switch ($run.task) {
        'all' { 'lint', 'test', 'test:e2e', 'build' }
        'e2e' { 'test:e2e' }
        default { $run.task }
    }
    foreach ($step in $steps) {
        if ($step -eq 'pdf-review') {
            $nodeHelp = & $node.Source --help 2>&1
            if ($LASTEXITCODE -ne 0 -or ($nodeHelp -join "`n") -notmatch '--experimental-strip-types') {
                throw 'Node type stripping is unavailable. Use the configured Node 24.15.0.'
            }
            $reviewScript = Join-Path $PSScriptRoot 'review-mandate-pdf.mjs'
            Write-RunLog "node --conditions=react-server --experimental-strip-types `"$reviewScript`" $RunId"
            & $node.Source --conditions=react-server --experimental-strip-types $reviewScript $RunId 2>&1 | ForEach-Object { $_.ToString() }
            $exitCode = $LASTEXITCODE
            Write-RunLog "pdf-review exited with code $exitCode"
            if ($exitCode -ne 0) { break }
            continue
        }
        [string[]]$npmArgs = switch ($step) {
            'test' { 'test' }
            'dev' { 'run', 'dev', '--', '--hostname', '127.0.0.1', '--port', '3000' }
            default { 'run', $step }
        }
        Write-RunLog "npm $($npmArgs -join ' ')"
        & $npm.Source @npmArgs 2>&1 | ForEach-Object { $_.ToString() }
        $exitCode = $LASTEXITCODE
        Write-RunLog "$step exited with code $exitCode"
        if ($exitCode -ne 0) { break }
    }
} catch {
    if ($exitCode -eq 0) { $exitCode = 1 }
    Write-RunLog $_.Exception.Message
} finally {
    $run.exitCode = $exitCode
    $run.status = if ($exitCode -eq 0) { 'succeeded' } else { 'failed' }
    Write-RunRecord $run
}
exit $exitCode

