param([string]$Only = '')
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$evidenceRoot = Join-Path $projectRoot 'output\2026-10-16-output-contract\binary-core'
$runRoot = Join-Path $evidenceRoot ('runs\' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $runRoot -Force | Out-Null
$compiler = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$framework = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$compression = Join-Path $framework 'System.IO.Compression.dll'
$compressionFiles = Join-Path $framework 'System.IO.Compression.FileSystem.dll'
$source = Join-Path $projectRoot 'windows\OutputArtifacts.cs'
$documentFiles = Join-Path $projectRoot 'windows\DocumentFiles.cs'
$tests = Join-Path $projectRoot 'tests\OutputArtifactsTests.cs'
$executable = Join-Path $runRoot 'OutputArtifactsTests.exe'
$inputs = @($source, $documentFiles, $tests, $PSCommandPath, $compiler, $compression, $compressionFiles, (Join-Path $framework 'System.Xml.dll'), (Join-Path $framework 'System.Web.Extensions.dll'))
$fingerprints = foreach ($file in $inputs) { $item = Get-Item -LiteralPath $file; [pscustomobject]@{ path = $item.FullName; length = $item.Length; sha256 = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() } }
$fingerprints | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $runRoot 'inputs.sha256.json') -Encoding UTF8
Copy-Item -LiteralPath $source -Destination (Join-Path $runRoot 'OutputArtifacts.cs.txt')
Copy-Item -LiteralPath $documentFiles -Destination (Join-Path $runRoot 'DocumentFiles.cs.txt')
Copy-Item -LiteralPath $tests -Destination (Join-Path $runRoot 'OutputArtifactsTests.cs.txt')
& $compiler /nologo /langversion:5 /target:exe "/out:$executable" "/r:$compression" "/r:$compressionFiles" /r:System.Xml.dll /r:System.Web.Extensions.dll $source $documentFiles $tests 2>&1 | Tee-Object -FilePath (Join-Path $runRoot 'compile.log')
if ($LASTEXITCODE -ne 0) { throw "Binary output core tests failed to compile. Evidence: $runRoot" }
$fixtures = Join-Path $runRoot 'fixtures'
if ($Only) { & $executable $fixtures $Only 2>&1 | Tee-Object -FilePath (Join-Path $runRoot 'test.log') }
else { & $executable $fixtures 2>&1 | Tee-Object -FilePath (Join-Path $runRoot 'test.log') }
$testExit = $LASTEXITCODE
$postflight = foreach ($file in $inputs) { [pscustomobject]@{ path = $file; sha256 = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() } }
$postflight | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $runRoot 'postflight.sha256.json') -Encoding UTF8
[pscustomobject]@{ exitCode = $testExit; only = $Only; runRoot = $runRoot; timestampUtc = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runRoot 'run.json') -Encoding UTF8
Write-Output "Evidence: $runRoot"
if ($testExit -ne 0) { throw "Binary output core tests failed. Evidence: $runRoot" }
