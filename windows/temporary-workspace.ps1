# Temporary output belongs to one invocation. Recovery backups and real profiles
# are not accepted by this helper; only newly created children of work are owned.
function Invoke-MaloLoggedNativeCommand {
    param([string]$Executable, [string[]]$Arguments, [string]$LogPath)
    $previousPreference = $ErrorActionPreference
    try {
        # Windows PowerShell reports redirected native stderr as ErrorRecord.
        # Preserve diagnostics and decide success from the native exit code.
        $ErrorActionPreference = 'Continue'
        $global:LASTEXITCODE = $null
        & $Executable @Arguments 2>&1 | Tee-Object -FilePath $LogPath -ErrorAction Stop | ForEach-Object { Write-Host $_ }
        $exitCode = $global:LASTEXITCODE
        if ($null -eq $exitCode) { throw "Native command did not return an exit code: $Executable" }
    } finally { $ErrorActionPreference = $previousPreference }
    return $exitCode
}

function Assert-MaloWorkspacePath {
    param([string]$ProjectRoot, [string]$Path)
    $root = [IO.Path]::GetFullPath($ProjectRoot).TrimEnd('\','/')
    $target = [IO.Path]::GetFullPath($Path).TrimEnd('\','/')
    $allowed = Join-Path $root 'work'
    if (-not $target.StartsWith($allowed + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw "Temporary path must be a child of work: $target" }
    $cursor = $target
    while (-not [string]::IsNullOrEmpty($cursor)) {
        if ((Test-Path -LiteralPath $cursor) -and ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Linked temporary path: $cursor" }
        $cursor = Split-Path -Parent $cursor
    }
    return $target
}

function Get-MaloSafeTemporaryFiles {
    param([string]$Path)
    $pending = New-Object 'System.Collections.Generic.Stack[string]'
    $pending.Push($Path)
    while ($pending.Count) {
        foreach ($item in Get-ChildItem -LiteralPath $pending.Pop() -Force) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked temporary content: $($item.FullName)" }
            if ($item.PSIsContainer) { $pending.Push($item.FullName) } else { $item }
        }
    }
}

function New-MaloTemporaryDirectory {
    param([string]$ProjectRoot, [string]$ParentRelativePath = 'work', [string]$Prefix, [string]$Category, [string]$EvidenceRoot)
    $id = [Guid]::NewGuid().ToString('N')
    $parent = Join-Path $ProjectRoot $ParentRelativePath
    $path = Assert-MaloWorkspacePath $ProjectRoot (Join-Path $parent ($Prefix + $id))
    if (-not $EvidenceRoot) { $EvidenceRoot = Join-Path $ProjectRoot "work\task-lifecycle\$Category" }
    $evidence = Assert-MaloWorkspacePath $ProjectRoot $EvidenceRoot
    if (Test-Path -LiteralPath $path) { throw "Temporary path already exists: $path" }
    New-Item -ItemType Directory -Path $path -Force | Out-Null
    New-Item -ItemType Directory -Path $evidence -Force | Out-Null
    $owner = [pscustomobject]@{ id=$id; path=$path; projectRoot=[IO.Path]::GetFullPath($ProjectRoot); category=$Category; createdAt=(Get-Date).ToString('o'); receipt=(Join-Path $evidence "$id.json") }
    $owner | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $path '.malo-temporary-owner.json') -Encoding UTF8
    return $owner
}

function Complete-MaloTemporaryDirectory {
    param($Owner, [bool]$Succeeded, [string]$FailureReason, [string[]]$RegenerableOnFailure = @())
    $receipt = [ordered]@{ category=$Owner.category; path=$Owner.path; id=$Owner.id; createdAt=$Owner.createdAt; finishedAt=(Get-Date).ToString('o'); succeeded=$Succeeded; failure=$FailureReason; status='retained'; createdBytes=$null; releasedBytes=0; retainedBytes=$null; retirementCondition='Resolve the failure and verify this exact path is no longer needed or occupied.'; protection='Real UserData, installation rollback, format readers and source recovery points are outside this lifecycle.' }
    try {
        $target = Assert-MaloWorkspacePath $Owner.projectRoot $Owner.path
        $marker = Join-Path $target '.malo-temporary-owner.json'
        $actual = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
        if ($actual.id -ne $Owner.id -or $actual.path -ne $target) { throw 'Temporary ownership changed.' }
        $files = @(Get-MaloSafeTemporaryFiles $target)
        $receipt.createdBytes = ($files | Measure-Object -Property Length -Sum).Sum
        # Detect occupied files before removing any directory content.
        foreach ($file in $files) {
            $stream = [IO.File]::Open($file.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
            $stream.Dispose()
        }
        if ($Succeeded) {
            Remove-Item -LiteralPath $target -Recurse -Force
            $receipt.releasedBytes = $receipt.createdBytes
            $receipt.retainedBytes = 0
            $receipt.status = 'released'
            $receipt.retirementCondition = $null
        } else {
            $candidates = @(foreach ($relative in $RegenerableOnFailure) {
                $candidate = Assert-MaloWorkspacePath $Owner.projectRoot (Join-Path $target $relative)
                if (-not $candidate.StartsWith($target + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Failure cleanup escaped the owned directory.' }
                $candidate
            })
            foreach ($candidate in $candidates) { if (Test-Path -LiteralPath $candidate) { Remove-Item -LiteralPath $candidate -Recurse -Force } }
            $receipt.retainedBytes = (@(Get-MaloSafeTemporaryFiles $target) | Measure-Object -Property Length -Sum).Sum
            $receipt.releasedBytes = $receipt.createdBytes - $receipt.retainedBytes
        }
    } catch {
        $receipt.status = 'cleanup-blocked'
        $receipt.cleanupError = $_.Exception.Message
        if ($null -ne $receipt.createdBytes) { $receipt.retainedBytes = $receipt.createdBytes - $receipt.releasedBytes }
        Write-Warning "Temporary output retained: $($Owner.path); $($_.Exception.Message)"
    }
    $receiptPath = Assert-MaloWorkspacePath $Owner.projectRoot $Owner.receipt
    $receipt | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $receiptPath -Encoding UTF8
    return [pscustomobject]$receipt
}
