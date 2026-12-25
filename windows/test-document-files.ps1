$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$testOutput = Join-Path $projectRoot 'work\DocumentFilesTests.exe'
$testRoot = Join-Path $projectRoot ('work\file-io-tests\' + [Guid]::NewGuid().ToString('N'))
$source = Join-Path $PSScriptRoot 'DocumentFiles.cs'
$testSource = Join-Path $projectRoot 'tests\DocumentFilesTests.cs'
& 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /target:exe "/out:$testOutput" $source $testSource
if ($LASTEXITCODE -ne 0) { throw 'File service tests failed to compile.' }
& $testOutput $testRoot
if ($LASTEXITCODE -ne 0) { throw 'File service checks failed.' }
