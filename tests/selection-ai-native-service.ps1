param()
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$evidenceRoot = Join-Path $projectRoot ('output\2026-11-13-selection-ai\fixture-smoke-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $evidenceRoot -Force | Out-Null
$providerScript = Join-Path $PSScriptRoot 'selection-ai-native-provider.mjs'
$providerRoot = Join-Path $evidenceRoot 'provider'
$providerProcess = $null
$succeeded = $false
try {
    $nodePath = (Get-Command node).Source
    $providerProcess = Start-Process -FilePath $nodePath -ArgumentList @(('"' + $providerScript + '"'), '--evidence-root', ('"' + $providerRoot + '"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $evidenceRoot 'provider-stdout.log') -RedirectStandardError (Join-Path $evidenceRoot 'provider-stderr.log')
    $readyPath = Join-Path $providerRoot 'runtime.json'
    $readyClock = [Diagnostics.Stopwatch]::StartNew()
    while (-not (Test-Path -LiteralPath $readyPath)) {
        if ($providerProcess.HasExited -or $readyClock.ElapsedMilliseconds -gt 5000) { throw 'Synthetic provider did not become ready.' }
        Start-Sleep -Milliseconds 50
    }
    $runtime = Get-Content -LiteralPath $readyPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $nativeOutput = Join-Path $evidenceRoot 'SelectionAiNativeFixtureSmoke.exe'
    $serviceSource = Join-Path $projectRoot 'windows\AiService.cs'
    $testSource = Join-Path $PSScriptRoot 'selection-ai-native-service.cs'
    $compilerArgs = @('/nologo', '/target:exe', '/platform:x64', ('/out:' + $nativeOutput), '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Security.dll', '/reference:System.Web.Extensions.dll', $serviceSource, $testSource)
    $compilerArgs += & (Join-Path $projectRoot 'windows\ai-provider-build-inputs.ps1') -NativeSourceDirectory (Join-Path $projectRoot 'windows')
    & 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' @compilerArgs 2>&1 | Set-Content -LiteralPath (Join-Path $evidenceRoot 'compile.log') -Encoding UTF8
    if ($LASTEXITCODE -ne 0) { throw 'Native fixture smoke failed to compile.' }
    & $nativeOutput $runtime.endpoint (Join-Path $evidenceRoot 'isolated-profile') 2>&1 | Tee-Object -FilePath (Join-Path $evidenceRoot 'service.log')
    if ($LASTEXITCODE -ne 0) { throw 'Native fixture smoke failed.' }
    $status = Invoke-RestMethod -Uri ($runtime.base + '/_fixture/status')
    if ($status.records.Count -ne 1 -or -not $status.records[0].exactSelection -or -not $status.records[0].shapeValid -or $status.records[0].outcome -ne 'responded') { throw 'Provider did not observe the exact synthetic request.' }
    $succeeded = $true
} finally {
    if ($providerProcess -and -not $providerProcess.HasExited) {
        try {
            if (Test-Path -LiteralPath (Join-Path $providerRoot 'runtime.json')) {
                $runtime = Get-Content -LiteralPath (Join-Path $providerRoot 'runtime.json') -Raw -Encoding UTF8 | ConvertFrom-Json
                Invoke-RestMethod -Uri ($runtime.base + '/_fixture/stop') -Method Post | Out-Null
            }
        } catch { }
        if (-not $providerProcess.WaitForExit(5000)) { Stop-Process -Id $providerProcess.Id; $providerProcess.WaitForExit() }
    }
    [ordered]@{
        succeeded = $succeeded
        productUiTested = $false
        realCredentialsUsed = $false
        providerExited = if ($providerProcess) { $providerProcess.HasExited } else { $true }
        productSource = if (Test-Path -LiteralPath (Join-Path $projectRoot 'windows\AiService.cs')) { (Get-FileHash -LiteralPath (Join-Path $projectRoot 'windows\AiService.cs') -Algorithm SHA256).Hash.ToLowerInvariant() } else { $null }
        reusedEvidence = 'output/2026-10-11-selection-ai/README.md: 11 browser cases and 63 native assertions; not rerun'
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $evidenceRoot 'receipt.json') -Encoding UTF8
    Write-Output ('Fixture evidence: ' + $evidenceRoot)
}
