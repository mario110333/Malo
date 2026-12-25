param(
    [string]$WebDirectory,
    [string]$NativeSourceDirectory,
    [string]$OutputDirectory,
    [ValidateSet('suite','measure','recovery')][string]$Mode = 'suite',
    [int]$Characters = 120000,
    [switch]$Baseline,
    [switch]$CompileOnly
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $WebDirectory) { $WebDirectory = Join-Path $projectRoot 'desktop-dist' }
if (-not $NativeSourceDirectory) { $NativeSourceDirectory = $PSScriptRoot }
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $projectRoot ('work\startup-feedback\native-' + [Guid]::NewGuid().ToString('N')) }
$WebDirectory = [IO.Path]::GetFullPath($WebDirectory)
$NativeSourceDirectory = [IO.Path]::GetFullPath($NativeSourceDirectory)
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
if (-not (Test-Path -LiteralPath (Join-Path $WebDirectory 'index.html'))) { throw 'Web resources are missing; this script does not rebuild them.' }
if ($Characters -lt 1 -or $Characters -gt 2000000) { throw 'Characters must be between 1 and 2000000.' }
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$packageRoot = Join-Path $PSScriptRoot 'packages\Microsoft.Web.WebView2.1.0.4191.47'
$core = Join-Path $packageRoot 'lib\net462\Microsoft.Web.WebView2.Core.dll'
$winforms = Join-Path $packageRoot 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'
$loader = Join-Path $packageRoot 'runtimes\win-x64\native\WebView2Loader.dll'
$output = Join-Path $OutputDirectory 'StartupFeedbackTests.exe'
$sources = @('MoonReader.cs','LocalUpdates.cs','SnapCaption.cs','DocumentFiles.cs','EncodingDialog.cs','NativeTheme.cs','ShellIntegration.cs') | ForEach-Object { Join-Path $NativeSourceDirectory $_ }
if (Test-Path -LiteralPath (Join-Path $NativeSourceDirectory 'LocalLinks.cs')) { $sources += Join-Path $NativeSourceDirectory 'LocalLinks.cs' }
if (Test-Path -LiteralPath (Join-Path $NativeSourceDirectory 'AiService.cs')) { $sources += Join-Path $NativeSourceDirectory 'AiService.cs' }
$sources += & (Join-Path $PSScriptRoot 'ai-provider-build-inputs.ps1') -NativeSourceDirectory $NativeSourceDirectory
if (Test-Path -LiteralPath (Join-Path $NativeSourceDirectory 'SaveReceipts.cs')) { $sources += Join-Path $NativeSourceDirectory 'SaveReceipts.cs' }
foreach ($outputSource in @('OutputArtifacts.cs','NativeOutput.cs','OutputFileIdentity.cs','OutputDestinationGuard.cs','NativeSources.cs')) { if (Test-Path -LiteralPath (Join-Path $NativeSourceDirectory $outputSource)) { $sources += Join-Path $NativeSourceDirectory $outputSource } }
$sources += Join-Path $projectRoot 'tests\StartupFeedbackTests.cs'
& 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /target:exe /platform:x64 /optimize+ /main:StartupFeedbackTests "/out:$output" /reference:System.dll /reference:System.Core.dll /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll /reference:System.Security.dll /reference:System.Xml.dll /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll /reference:Microsoft.VisualBasic.dll "/reference:$core" "/reference:$winforms" $sources
if ($LASTEXITCODE -ne 0) { throw 'Startup feedback tests failed to compile.' }
Copy-Item -LiteralPath $core,$winforms,$loader -Destination $OutputDirectory -Force
if ($CompileOnly) { Write-Output $output; return }
$variant = if ($Baseline) { 'baseline' } else { 'current' }
& $output $OutputDirectory $WebDirectory $Mode $variant $Characters $NativeSourceDirectory
if ($LASTEXITCODE -ne 0) { throw 'Startup feedback tests failed.' }
if ($Mode -eq 'recovery') { Write-Output 'Startup recovery checks passed.' }
else { Write-Output (Join-Path $OutputDirectory 'samples.json') }
