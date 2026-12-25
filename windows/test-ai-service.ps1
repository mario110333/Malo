param([switch]$CompileForm)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'temporary-workspace.ps1')
$evidenceRoot = Join-Path $projectRoot 'output\2026-10-11-selection-ai'
New-Item -ItemType Directory -Path $evidenceRoot -Force | Out-Null
$owner = New-MaloTemporaryDirectory -ProjectRoot $projectRoot -ParentRelativePath 'work\selection-ai' -Category 'selection-ai'
$succeeded = $false
$failureReason = $null
try {
    $output = Join-Path $owner.path 'AiServiceTests.exe'
    $arguments = @('/nologo','/target:exe','/platform:x64',"/out:$output",'/reference:System.dll','/reference:System.Core.dll','/reference:System.Security.dll','/reference:System.Web.Extensions.dll',(Join-Path $PSScriptRoot 'AiService.cs'),(Join-Path $projectRoot 'tests\AiServiceTests.cs'))
    $arguments += & (Join-Path $PSScriptRoot 'ai-provider-build-inputs.ps1') -NativeSourceDirectory $PSScriptRoot
    $exitCode = Invoke-MaloLoggedNativeCommand -Executable 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' -Arguments $arguments -LogPath (Join-Path $evidenceRoot 'native-ai-compile.log')
    if ($exitCode -ne 0) { throw 'Native AI service failed to compile.' }
    $exitCode = Invoke-MaloLoggedNativeCommand -Executable $output -Arguments @($owner.path) -LogPath (Join-Path $evidenceRoot 'native-ai-test.log')
    if ($exitCode -ne 0) { throw 'Native AI service checks failed.' }
    if ($CompileForm) {
        $package = Join-Path $PSScriptRoot 'packages\Microsoft.Web.WebView2.1.0.4191.47\lib\net462'
        $sources = @('MoonReader.cs','LocalLinks.cs','AiService.cs','LocalUpdates.cs','SnapCaption.cs','DocumentFiles.cs','OutputArtifacts.cs','NativeOutput.cs','OutputFileIdentity.cs','OutputDestinationGuard.cs','NativeSources.cs','SaveReceipts.cs','EncodingDialog.cs','NativeTheme.cs','ShellIntegration.cs') | ForEach-Object { Join-Path $PSScriptRoot $_ }
        $arguments = @('/nologo','/target:winexe','/platform:x64',"/out:$(Join-Path $owner.path 'Malo-AiCompile.exe')",'/reference:System.dll','/reference:System.Core.dll','/reference:System.Security.dll','/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll','/reference:System.Web.Extensions.dll','/reference:System.Xml.dll','/reference:System.IO.Compression.dll','/reference:System.IO.Compression.FileSystem.dll','/reference:Microsoft.VisualBasic.dll',"/reference:$(Join-Path $package 'Microsoft.Web.WebView2.Core.dll')","/reference:$(Join-Path $package 'Microsoft.Web.WebView2.WinForms.dll')") + $sources
        $arguments += & (Join-Path $PSScriptRoot 'ai-provider-build-inputs.ps1') -NativeSourceDirectory $PSScriptRoot
        $exitCode = Invoke-MaloLoggedNativeCommand -Executable 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' -Arguments $arguments -LogPath (Join-Path $evidenceRoot 'native-form-compile.log')
        if ($exitCode -ne 0) { throw 'ReaderForm with AI bridge failed to compile.' }
    }
    $succeeded = $true
} catch { $failureReason = $_.Exception.Message; throw }
finally {
    $lifecycle = Complete-MaloTemporaryDirectory -Owner $owner -Succeeded $succeeded -FailureReason $failureReason -RegenerableOnFailure @('AiServiceTests.exe','Malo-AiCompile.exe')
    Copy-Item -LiteralPath $owner.receipt -Destination (Join-Path $evidenceRoot 'native-ai-lifecycle.json') -Force
    if ($succeeded -and $lifecycle.status -ne 'released') { throw 'AI checks passed but owned test cleanup was blocked.' }
}
