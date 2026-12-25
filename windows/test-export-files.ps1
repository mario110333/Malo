param([string]$OutputRoot)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $OutputRoot) { $OutputRoot = Join-Path $projectRoot ('output\2026-10-16-output-contract\files-' + [Guid]::NewGuid().ToString('N')) }
$OutputRoot = [IO.Path]::GetFullPath($OutputRoot)
if (Test-Path -LiteralPath $OutputRoot) { throw 'Use a new, exclusively owned output directory.' }
New-Item -ItemType Directory -Path $OutputRoot | Out-Null
Set-Content -LiteralPath (Join-Path $OutputRoot 'owner.txt') -Value 'Malo ExportFilesTests; isolated synthetic files only' -Encoding UTF8
$source = Join-Path $PSScriptRoot 'DocumentFiles.cs'
$testSource = Join-Path $projectRoot 'tests\ExportFilesTests.cs'
$executable = Join-Path $OutputRoot 'ExportFilesTests.exe'
@($source, $testSource, $PSCommandPath) | ForEach-Object { @{ path = $_; sha256 = (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash.ToLowerInvariant() } } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $OutputRoot 'sources.json') -Encoding UTF8
& 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /target:exe "/out:$executable" $source $testSource 2>&1 | Tee-Object -FilePath (Join-Path $OutputRoot 'compile.log')
if ($LASTEXITCODE -ne 0) { throw 'Output file protection tests failed to compile.' }
& $executable (Join-Path $OutputRoot 'fixtures') 2>&1 | Tee-Object -FilePath (Join-Path $OutputRoot 'checks.log')
if ($LASTEXITCODE -ne 0) { throw 'Output file protection checks failed.' }
