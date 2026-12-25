param([string]$Group)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runRoot = Join-Path $projectRoot ('output\2026-10-16-output-contract\host-core\' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $runRoot | Out-Null
$sources = @('DocumentFiles.cs','OutputArtifacts.cs','NativeOutput.cs') | ForEach-Object { Join-Path $PSScriptRoot $_ }
$sources += Join-Path $projectRoot 'tests\NativeOutputHostTests.cs'
$sources | ForEach-Object { @{ path=$_; sha256=(Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash.ToLowerInvariant() } } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runRoot 'sources.json') -Encoding UTF8
foreach ($source in $sources) { Copy-Item -LiteralPath $source -Destination (Join-Path $runRoot ([IO.Path]::GetFileName($source) + '.txt')) }
$executable = Join-Path $runRoot 'NativeOutputHostTests.exe'
& 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /langversion:5 /target:exe "/out:$executable" /reference:System.dll /reference:System.Core.dll /reference:System.Web.Extensions.dll /reference:System.Xml.dll /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll $sources 2>&1 | Tee-Object -FilePath (Join-Path $runRoot 'compile.log')
if ($LASTEXITCODE -ne 0) { throw "Native output host compile failed: $runRoot" }
$testArguments=@((Join-Path $runRoot 'fixtures'));if($Group){$testArguments+=$Group}
& $executable $testArguments 2>&1 | Tee-Object -FilePath (Join-Path $runRoot 'test.log')
if ($LASTEXITCODE -ne 0) { throw "Native output host protection failed: $runRoot" }
Write-Output "Evidence: $runRoot"
