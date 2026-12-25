param()
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$runRoot=Join-Path $projectRoot ('output\2026-10-16-source-catalog\core\' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $runRoot | Out-Null
$sources=@((Join-Path $PSScriptRoot 'DocumentFiles.cs'),(Join-Path $PSScriptRoot 'NativeSources.cs'),(Join-Path $projectRoot 'tests\NativeSourceCatalogTests.cs'))
$sources | ForEach-Object { Copy-Item -LiteralPath $_ -Destination (Join-Path $runRoot ([IO.Path]::GetFileName($_)+'.txt')); @{path=$_;sha256=(Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash.ToLowerInvariant()} } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runRoot 'sources.json') -Encoding UTF8
$executable=Join-Path $runRoot 'NativeSourceCatalogTests.exe'
& 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /langversion:5 /target:exe "/out:$executable" /reference:System.dll /reference:System.Core.dll /reference:System.Web.Extensions.dll /reference:System.Xml.dll $sources 2>&1 | Tee-Object -FilePath (Join-Path $runRoot 'compile.log')
if($LASTEXITCODE -ne 0){throw "Compile failed: $runRoot"}
& $executable 2>&1 | Tee-Object -FilePath (Join-Path $runRoot 'test.log')
if($LASTEXITCODE -ne 0){throw "Checks failed: $runRoot"}
Write-Output "Evidence: $runRoot"
