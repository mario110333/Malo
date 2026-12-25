param(
    [Parameter(Mandatory = $true)][string]$TrialDirectory,
    [switch]$CompileOnly,
    [switch]$QuickRestart
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'temporary-workspace.ps1')
if ($env:WEBVIEW2_USER_DATA_FOLDER -or $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS) {
    throw 'Use a clean WebView2 environment for this isolated test.'
}
function Resolve-MaloTestTrial([string]$Directory) {
    $path = (Resolve-Path -LiteralPath $Directory).ProviderPath
    Assert-MaloWorkspacePath -ProjectRoot $root -Path $path | Out-Null
    $binary = Join-Path $path 'Malo-Trial.exe'
    . (Join-Path $PSScriptRoot 'build-version.ps1')
    . (Join-Path $PSScriptRoot 'preview-channel.ps1')
    $node = & (Join-Path $PSScriptRoot 'resolve-node.ps1') -PackageJsonPath (Join-Path $root 'package.json')
    Assert-MaloPreviewBuild $path (Get-MaloPreviewIdentity $root $node) -Trial
    return $binary
}
$exe = Resolve-MaloTestTrial $TrialDirectory
$trial = Split-Path -Parent $exe
$expectedHost = '127.0.0.83'

$owner = New-MaloTemporaryDirectory -ProjectRoot $root -Prefix 'desktop-save-restart-' -Category 'desktop-save-restart'
$run = $owner.path
$evidence = $owner.receipt.Substring(0, $owner.receipt.Length - 5)
Write-Output "Evidence: $evidence"
$success = $false
$reason = $null
try {
    $source = Join-Path $root 'tests\DesktopSaveRestartTests.cs'
    $probe = Join-Path $run 'DesktopSaveRestartTests.exe'
    $fixtures = Join-Path $run 'fixtures'
    foreach ($name in 'Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll') {
        Copy-Item -LiteralPath (Join-Path $trial $name) -Destination $run
    }
    $core = Join-Path $run 'Microsoft.Web.WebView2.Core.dll'
    $forms = Join-Path $run 'Microsoft.Web.WebView2.WinForms.dll'
    $inputs = @($exe,$source,$PSCommandPath,$core,$forms,(Join-Path $trial 'app\index.html'))
    Get-FileHash -LiteralPath $inputs |
        Select-Object Path,Hash | ConvertTo-Json | Set-Content -LiteralPath ($evidence + '-inputs.json') -Encoding UTF8
    & "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /platform:x64 /target:exe /codepage:65001 "/out:$probe" /reference:System.dll /reference:System.Core.dll /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll "/reference:$core" "/reference:$forms" $source
    if ($LASTEXITCODE -ne 0) { throw 'Could not compile restart tests.' }
    if ($CompileOnly) { $success = $true; Write-Output 'Desktop restart compiled.'; return }
    $phases = if ($QuickRestart) { 'open','reopen' } else { 'interrupt','recover','verify' }
    foreach ($phase in $phases) {
        & $probe $exe $fixtures $phase $expectedHost | Tee-Object -FilePath ("$evidence-$phase.log")
        if ($LASTEXITCODE -ne 0) { throw "Failed at $phase. Evidence: $evidence" }
    }
    $success = $true
} catch {
    $reason = $_.Exception.Message
    throw
} finally {
    # WebView2 can keep a profile open for a few seconds after the last form.
    $processReceipt = Join-Path $fixtures 'webview-processes.json'
    if (Test-Path -LiteralPath $processReceipt) {
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $ids = @(Get-Content -LiteralPath $processReceipt -Raw | ConvertFrom-Json)
        foreach ($id in $ids) {
            $child = Get-Process -Id $id -ErrorAction SilentlyContinue
            if ($child -and $child.ProcessName -eq 'msedgewebview2') {
                $null = $child.WaitForExit([Math]::Max(0, [int](10000 - $clock.ElapsedMilliseconds)))
            }
        }
    }
    $result = Complete-MaloTemporaryDirectory -Owner $owner -Succeeded $success -FailureReason $reason
    if ($success -and $result.status -ne 'released') { throw "Cleanup blocked. See $($owner.receipt)" }
}
if ($QuickRestart) { Write-Output 'PASS: normal close, immediate reopen, restored document and workspace origin.' }
else { Write-Output 'PASS: native save, interrupted receipt, restart deadline, close cancellation, retry, durable history, clean close and fresh reopen.' }
