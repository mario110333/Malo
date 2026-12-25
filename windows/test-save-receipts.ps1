param()
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runRoot = Join-Path $projectRoot ('output\2026-11-13-n-save-settings\save-receipts-core\' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $runRoot | Out-Null
$sources = @(
    (Join-Path $PSScriptRoot 'DocumentFiles.cs'),
    (Join-Path $PSScriptRoot 'NativeSources.cs'),
    (Join-Path $PSScriptRoot 'SaveReceipts.cs'),
    (Join-Path $projectRoot 'tests\SaveReceiptTests.cs')
)
$inputs = @($sources) + @($PSCommandPath)
$fingerprints = foreach ($source in $inputs) {
    Copy-Item -LiteralPath $source -Destination (Join-Path $runRoot ([IO.Path]::GetFileName($source) + '.txt'))
    @{ path = $source; sha256 = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant() }
}
$fingerprints | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runRoot 'sources.json') -Encoding UTF8
$executable = Join-Path $runRoot 'SaveReceiptTests.exe'
& 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /langversion:5 /target:exe "/out:$executable" /reference:System.dll /reference:System.Core.dll /reference:System.Web.Extensions.dll /reference:System.Xml.dll $sources 2>&1 | Tee-Object -FilePath (Join-Path $runRoot 'compile.log')
if ($LASTEXITCODE -ne 0) { throw "Save receipt tests failed to compile. Evidence: $runRoot" }
& $executable (Join-Path $runRoot 'fixtures') 2>&1 | Tee-Object -FilePath (Join-Path $runRoot 'test.log')
$testExit = $LASTEXITCODE
[pscustomobject]@{ exitCode = $testExit; timestampUtc = (Get-Date).ToUniversalTime().ToString('o'); evidence = $runRoot } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runRoot 'run.json') -Encoding UTF8
Write-Output "Evidence: $runRoot"
if ($testExit -ne 0) { throw "Save receipt checks failed. Evidence: $runRoot" }
