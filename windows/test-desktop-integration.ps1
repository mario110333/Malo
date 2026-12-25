param(
    [ValidateSet('all','navigation','navigation-legacy','navigation-trial','output-preview-trial','annotation-workflow','source-retainers','source-no-reply','source-handoff','source-save','source-association','source-search','source-live','source-catalog','output','output-binary','output-close-legacy','output-base','output-feedback','output-recovery','output-previewclose','files','save-picker','imports','window','visual','unified','resources')][string]$Group = 'all',
    [string]$FrontendRoot,
    [switch]$CompileOnly
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'temporary-workspace.ps1')
. (Join-Path $PSScriptRoot 'build-version.ps1')
if (-not $FrontendRoot) { $FrontendRoot = Join-Path $projectRoot 'work\staging\Malo\app' }
if ($Group -ne 'save-picker' -and -not (Test-Path -LiteralPath (Join-Path $FrontendRoot 'index.html'))) { throw 'Built frontend index.html is missing.' }
$owner = New-MaloTemporaryDirectory -ProjectRoot $projectRoot -ParentRelativePath 'work\desktop-integration' -Category 'desktop-integration'
$testRoot = $owner.path
$succeeded = $false
$failureReason = $null
$evidencePrefix = $owner.receipt.Substring(0, $owner.receipt.Length - 5)
try {
    $packageRoot = Join-Path $PSScriptRoot 'packages\Microsoft.Web.WebView2.1.0.4191.47'
    $core = Join-Path $packageRoot 'lib\net462\Microsoft.Web.WebView2.Core.dll'
    $winforms = Join-Path $packageRoot 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'
    $loader = Join-Path $packageRoot 'runtimes\win-x64\native\WebView2Loader.dll'
    $binaryRoot = Join-Path $testRoot 'bin'
    New-Item -ItemType Directory -Path $binaryRoot | Out-Null
    # Exercise both executable identities with the same offscreen test main.
    # The existing profile directory, not the executable name, pins the origin.
    $probeName = 'DesktopIntegrationTests.exe'
    if ($Group -in 'navigation-trial','output-preview-trial') {
        $probeName = 'Malo-Trial.exe'
        if ($Group -eq 'navigation-trial') { $Group = 'navigation' }
    }
    $output = Join-Path $binaryRoot $probeName
    $sources = @((Join-Path $PSScriptRoot 'MoonReader.cs'), (Join-Path $PSScriptRoot 'LocalLinks.cs'), (Join-Path $PSScriptRoot 'AiService.cs'), (Join-Path $PSScriptRoot 'LocalUpdates.cs'), (Join-Path $PSScriptRoot 'SnapCaption.cs'), (Join-Path $PSScriptRoot 'DocumentFiles.cs'), (Join-Path $PSScriptRoot 'OutputArtifacts.cs'), (Join-Path $PSScriptRoot 'NativeOutput.cs'), (Join-Path $PSScriptRoot 'EncodingDialog.cs'), (Join-Path $PSScriptRoot 'NativeTheme.cs'), (Join-Path $PSScriptRoot 'ShellIntegration.cs'), (Join-Path $projectRoot 'tests\DesktopIntegrationTests.cs'))
    $sources += & (Join-Path $PSScriptRoot 'ai-provider-build-inputs.ps1') -NativeSourceDirectory $PSScriptRoot
    if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'SaveReceipts.cs')) { $sources += Join-Path $PSScriptRoot 'SaveReceipts.cs' }
    $compilerArguments = @('/nologo', '/target:exe', '/platform:x64', '/main:DesktopIntegrationTests', "/out:$output", '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', '/reference:System.Web.Extensions.dll','/reference:System.Security.dll', '/reference:System.Xml.dll', '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll', '/reference:Microsoft.VisualBasic.dll', "/reference:$core", "/reference:$winforms") + $sources
    $compilerArguments += @((Join-Path $PSScriptRoot 'OutputFileIdentity.cs'), (Join-Path $PSScriptRoot 'OutputDestinationGuard.cs'), (Join-Path $PSScriptRoot 'NativeSources.cs'))
    $versionSource = New-MaloVersionSource (Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Encoding UTF8 -Raw | ConvertFrom-Json).version
    try {
        $compilerArguments += $versionSource
        $compilerExit = Invoke-MaloLoggedNativeCommand -Executable 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' -Arguments $compilerArguments -LogPath ($evidencePrefix + '-compile.log')
    } finally { Remove-Item -LiteralPath $versionSource }
    if ($compilerExit -ne 0) { throw 'Desktop integration tests failed to compile.' }
    if ($CompileOnly) { $succeeded = $true; Write-Output 'Desktop integration compiled.'; return }
    Copy-Item -LiteralPath $core,$winforms,$loader -Destination $binaryRoot
    $testExit = Invoke-MaloLoggedNativeCommand -Executable $output -Arguments @($testRoot, $FrontendRoot, $Group) -LogPath ($evidencePrefix + '-test.log')
    if ($testExit -ne 0) { throw 'Desktop integration tests failed.' }
    $succeeded = $true
} catch {
    $failureReason = $_.Exception.Message
    throw
} finally {
    # WebView child processes can outlive a successfully disposed control briefly.
    # Wait only for IDs reported by this isolated environment; never kill them.
    $processReceipt = Join-Path $testRoot 'webview-processes.json'
    if (Test-Path -LiteralPath $processReceipt) {
        $knownProcesses = @(Get-Content -LiteralPath $processReceipt -Raw | ConvertFrom-Json)
        $drainWatch = [Diagnostics.Stopwatch]::StartNew()
        do {
            $remainingProcesses = @(foreach ($entry in $knownProcesses) { Get-Process -Id $entry.processId -ErrorAction SilentlyContinue })
            if ($remainingProcesses.Count -eq 0 -or $drainWatch.ElapsedMilliseconds -ge 10000) { break }
            Start-Sleep -Milliseconds 100
        } while ($true)
        $drainPath = if ($env:MALO_OUTPUT_EVIDENCE_ROOT) { Join-Path $env:MALO_OUTPUT_EVIDENCE_ROOT 'process-drain.json' } else { $evidencePrefix + '-process-drain.json' }
        @{ elapsedMs = $drainWatch.ElapsedMilliseconds; remainingKnownPids = @($remainingProcesses | ForEach-Object Id); terminatedByTest = $false } | ConvertTo-Json | Set-Content -LiteralPath $drainPath -Encoding UTF8
    }
    $lifecycle = Complete-MaloTemporaryDirectory -Owner $owner -Succeeded $succeeded -FailureReason $failureReason -RegenerableOnFailure @('bin\DesktopIntegrationTests.exe','bin\Malo-Trial.exe','bin\Microsoft.Web.WebView2.Core.dll','bin\Microsoft.Web.WebView2.WinForms.dll','bin\WebView2Loader.dll')
    if ($succeeded -and $lifecycle.status -ne 'released') { throw "Desktop checks passed but cleanup was blocked; see $($owner.receipt)" }
}
