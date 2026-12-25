param([switch]$Bridge)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'temporary-workspace.ps1')
$owner = New-MaloTemporaryDirectory -ProjectRoot $projectRoot -ParentRelativePath 'work\original-files' -Category 'original-files'
$succeeded = $false
$failureReason = $null
$evidencePrefix = $owner.receipt.Substring(0, $owner.receipt.Length - 5)
try {
    $output = Join-Path $owner.path 'OriginalFilesTests.exe'
    if ($Bridge) {
        $packageRoot = Join-Path $PSScriptRoot 'packages\Microsoft.Web.WebView2.1.0.4191.47'
        $core = Join-Path $packageRoot 'lib\net462\Microsoft.Web.WebView2.Core.dll'
        $winforms = Join-Path $packageRoot 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'
        $loader = Join-Path $packageRoot 'runtimes\win-x64\native\WebView2Loader.dll'
        $sources = @('MoonReader.cs','LocalLinks.cs','AiService.cs','LocalUpdates.cs','SnapCaption.cs','DocumentFiles.cs','OutputArtifacts.cs','NativeOutput.cs','OutputFileIdentity.cs','OutputDestinationGuard.cs','NativeSources.cs','EncodingDialog.cs','NativeTheme.cs','ShellIntegration.cs') | ForEach-Object { Join-Path $PSScriptRoot $_ }
        $sources += & (Join-Path $PSScriptRoot 'ai-provider-build-inputs.ps1') -NativeSourceDirectory $PSScriptRoot
        if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'SaveReceipts.cs')) { $sources += Join-Path $PSScriptRoot 'SaveReceipts.cs' }
        $sources += Join-Path $projectRoot 'tests\OriginalFilesBridgeTests.cs'
        $arguments = @('/nologo','/target:exe','/platform:x64','/main:OriginalFilesBridgeTests',"/out:$output",'/reference:System.dll','/reference:System.Core.dll','/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll','/reference:System.Web.Extensions.dll','/reference:System.Security.dll','/reference:System.Xml.dll','/reference:System.IO.Compression.dll','/reference:System.IO.Compression.FileSystem.dll','/reference:Microsoft.VisualBasic.dll',"/reference:$core","/reference:$winforms") + $sources
        Copy-Item -LiteralPath $core,$winforms,$loader -Destination $owner.path
    } else {
        $native = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'MoonReader.cs') -Raw
        $start = $native.IndexOf('internal sealed class OriginalFile' + [Environment]::NewLine)
        if ($start -lt 0) { $start = $native.IndexOf("internal sealed class OriginalFile`n") }
        if ($start -lt 0) { throw 'Original service source marker missing.' }
        $service = Join-Path $owner.path 'OriginalFiles.cs'
        ('using System; using System.IO;' + [Environment]::NewLine + $native.Substring($start)) | Set-Content -LiteralPath $service -Encoding UTF8
        $arguments = @('/nologo','/target:exe',"/out:$output",(Join-Path $PSScriptRoot 'DocumentFiles.cs'),$service,(Join-Path $projectRoot 'tests\OriginalFilesTests.cs'))
    }
    $compilerExit = Invoke-MaloLoggedNativeCommand -Executable 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' -Arguments $arguments -LogPath ($evidencePrefix + '-compile.log')
    if ($compilerExit -ne 0) { throw 'Original file tests failed to compile.' }
    $testExit = Invoke-MaloLoggedNativeCommand -Executable $output -Arguments @($owner.path) -LogPath ($evidencePrefix + '-test.log')
    if ($testExit -ne 0) { throw 'Original file checks failed.' }
    $succeeded = $true
} catch {
    $failureReason = $_.Exception.Message
    throw
} finally {
    $lifecycle = Complete-MaloTemporaryDirectory -Owner $owner -Succeeded $succeeded -FailureReason $failureReason -RegenerableOnFailure @('OriginalFilesTests.exe','OriginalFiles.cs','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll')
    if ($succeeded -and $lifecycle.status -ne 'released') { throw "Original checks passed but cleanup was blocked; see $($owner.receipt)" }
}
