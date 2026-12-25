param([ValidateSet('normal','junction')][string]$Group='normal')
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$runRoot=Join-Path $projectRoot ('output\2026-10-16-output-source-fallback\core\run-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $runRoot | Out-Null
$fixtureRoot=Join-Path $runRoot 'fixtures'
New-Item -ItemType Directory -Path $fixtureRoot | Out-Null
'malo-output-source-fallback-v1' | Set-Content -LiteralPath (Join-Path $fixtureRoot '.owner') -Encoding UTF8
$sources=@('DocumentFiles.cs','OutputFileIdentity.cs','OutputDestinationGuard.cs') | ForEach-Object { Join-Path $PSScriptRoot $_ }
$sources+=Join-Path $projectRoot 'tests\OutputDestinationGuardTests.cs'
$sources | ForEach-Object { @{path=$_;sha256=(Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash.ToLowerInvariant()} } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runRoot 'sources.json') -Encoding UTF8
foreach($source in $sources){Copy-Item -LiteralPath $source -Destination (Join-Path $runRoot ([IO.Path]::GetFileName($source)+'.txt'))}
$exe=Join-Path $runRoot 'OutputDestinationGuardTests.exe'
& 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /langversion:5 /target:exe "/out:$exe" $sources 2>&1 | Tee-Object -FilePath (Join-Path $runRoot 'compile.log')
if($LASTEXITCODE-ne 0){throw "Destination protection compile failed: $runRoot"}
if($Group-eq 'junction'){
    $profile=Join-Path $fixtureRoot 'profile';New-Item -ItemType Directory -Path $profile | Out-Null
    New-Item -ItemType Junction -Path (Join-Path $fixtureRoot 'alias') -Target $profile | Out-Null
}
& $exe $fixtureRoot $Group 2>&1 | Tee-Object -FilePath (Join-Path $runRoot 'test.log')
$testExit=$LASTEXITCODE
@{group=$Group;exitCode=$testExit;fixturesRetained=$true;processExited=$true;runRoot=$runRoot} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runRoot 'result.json') -Encoding UTF8
if($testExit-ne 0){throw "Destination protection failed: $runRoot"}
Write-Output "Evidence: $runRoot"
