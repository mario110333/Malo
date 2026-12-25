param([string]$OutputRoot, [ValidateSet('All','Hardlinks','Paths')][string]$Group = 'All')
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$packageRoot = [IO.Path]::GetFullPath((Join-Path $projectRoot 'output\2026-10-16-output-source-identity'))

function Assert-OrdinaryDirectoryChain([string]$Path) {
    $checkedPath = [IO.Path]::GetFullPath($Path)
    while ($checkedPath) {
        if (Test-Path -LiteralPath $checkedPath) {
            $checkedItem = Get-Item -LiteralPath $checkedPath -Force
            if (-not $checkedItem.PSIsContainer -or ($checkedItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw "Owned test directory chain is not an ordinary directory: $checkedPath"
            }
        }
        $checkedParent = [IO.Path]::GetDirectoryName($checkedPath)
        if ($checkedParent -eq $checkedPath) { break }
        $checkedPath = $checkedParent
    }
}

Assert-OrdinaryDirectoryChain $packageRoot
if (-not (Test-Path -LiteralPath $packageRoot)) { New-Item -ItemType Directory -Path $packageRoot | Out-Null }
if (-not $OutputRoot) { $OutputRoot = Join-Path $packageRoot ('run-' + [Guid]::NewGuid().ToString('N')) }
$OutputRoot = [IO.Path]::GetFullPath($OutputRoot)
if (-not [String]::Equals([IO.Path]::GetDirectoryName($OutputRoot), $packageRoot, [StringComparison]::OrdinalIgnoreCase) -or
    [IO.Path]::GetFileName($OutputRoot) -notmatch '^run-[0-9a-f]{32}$') { throw 'Use a new run-UUID directory directly inside this package workspace output root.' }
if (Test-Path -LiteralPath $OutputRoot) { throw 'The run root must not already exist; previous evidence is never overwritten.' }
Assert-OrdinaryDirectoryChain $OutputRoot
New-Item -ItemType Directory -Path $OutputRoot | Out-Null
$owner = 'malo-output-file-identity-' + [Guid]::NewGuid().ToString('N')
Set-Content -LiteralPath (Join-Path $OutputRoot '.owner') -Value $owner -Encoding UTF8

$source = Join-Path $PSScriptRoot 'OutputFileIdentity.cs'
$tests = Join-Path $projectRoot 'tests\OutputFileIdentityTests.cs'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$framework = Split-Path -Parent $compiler
$exe = Join-Path $OutputRoot 'OutputFileIdentityTests.exe'
$sourceCopy = Join-Path $OutputRoot 'source'
New-Item -ItemType Directory -Path $sourceCopy | Out-Null
Copy-Item -LiteralPath $source -Destination (Join-Path $sourceCopy 'OutputFileIdentity.cs.txt')
Copy-Item -LiteralPath $tests -Destination (Join-Path $sourceCopy 'OutputFileIdentityTests.cs.txt')
Copy-Item -LiteralPath $PSCommandPath -Destination (Join-Path $sourceCopy 'test-output-file-identity.ps1.txt')
$dependencies = @($source, $tests, $PSCommandPath, $compiler, (Join-Path $framework 'mscorlib.dll'), (Join-Path $framework 'System.dll'), (Join-Path $framework 'System.Core.dll'), (Join-Path $framework 'System.Web.Extensions.dll'))
$hashes = foreach ($dependency in $dependencies) { $dependencyItem = Get-Item -LiteralPath $dependency; [ordered]@{ path=$dependency; bytes=$dependencyItem.Length; sha256=(Get-FileHash -LiteralPath $dependency -Algorithm SHA256).Hash.ToLowerInvariant() } }
[ordered]@{ ownedRoot=$OutputRoot; owner=$owner; selectedGroup=$Group; os=[Environment]::OSVersion.VersionString; is64BitProcess=[Environment]::Is64BitProcess; compiler=$compiler; sourcesAndDependencies=@($hashes) } |
    ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $OutputRoot 'inputs.json') -Encoding UTF8

$compileExit = $null
$testExit = $null
try {
    & $compiler /nologo /langversion:5 /platform:x64 /target:exe "/out:$exe" /r:System.Web.Extensions.dll $source $tests 2>&1 |
        Tee-Object -FilePath (Join-Path $OutputRoot 'compile.log')
    $compileExit = $LASTEXITCODE
    if ($compileExit -ne 0) { throw 'OutputFileIdentity helper tests failed to compile; evidence retained.' }
    & $exe $OutputRoot $owner $Group 2>&1 | Tee-Object -FilePath (Join-Path $OutputRoot 'checks.log')
    $testExit = $LASTEXITCODE
    if ($testExit -ne 0) { throw 'OutputFileIdentity helper tests failed; evidence retained.' }
} finally {
    # No recursive cleanup: source, executable, raw failures and synthetic
    # fixtures remain under the exact marked run directory for inspection.
    [ordered]@{ ownedRoot=$OutputRoot; selectedGroup=$Group; compileExit=$compileExit; testExit=$testExit; childCommandReturned=$true;
        fixturesRetained=$true; recursiveDeletionPerformed=$false; applicationProcessesCreated=0; installed=$false; userFilesTouched=$false } |
        ConvertTo-Json | Set-Content -LiteralPath (Join-Path $OutputRoot 'lifecycle.json') -Encoding UTF8
}
