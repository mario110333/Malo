param(
    [string]$ResourceDirectory,
    [string]$IndexFile,
    [string]$NativeSourceDirectory,
    [string]$OutputDirectory,
    [switch]$Baseline,
    [switch]$CompileOnly,
    [switch]$NativeWindowOnly,
    [switch]$OffscreenOnly
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $ResourceDirectory) { $ResourceDirectory = Join-Path $projectRoot 'public' }
if (-not $IndexFile) { $IndexFile = Join-Path $projectRoot 'desktop\index.html' }
if (-not $NativeSourceDirectory) { $NativeSourceDirectory = $PSScriptRoot }
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $projectRoot ('work\startup-layout\run-' + [Guid]::NewGuid().ToString('N')) }
$ResourceDirectory = [IO.Path]::GetFullPath($ResourceDirectory)
$IndexFile = [IO.Path]::GetFullPath($IndexFile)
$NativeSourceDirectory = [IO.Path]::GetFullPath($NativeSourceDirectory)
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
$artwork = if ($Baseline) {
    'app-128.png'
} else {
    'startup\word-light.png', 'startup\word-dark.png', 'startup\fold-light.png', 'startup\fold-dark.png', 'startup\face.png'
}
$inputs = @($IndexFile, (Join-Path $NativeSourceDirectory 'MoonReader.cs'))
foreach ($name in $artwork) { $inputs += Join-Path $ResourceDirectory "branding\$name" }
foreach ($required in $inputs) {
    if (-not (Test-Path -LiteralPath $required)) { throw "Missing layout fixture input: $required" }
}
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$packageRoot = Join-Path $PSScriptRoot 'packages\Microsoft.Web.WebView2.1.0.4191.47'
$core = Join-Path $packageRoot 'lib\net462\Microsoft.Web.WebView2.Core.dll'
$winforms = Join-Path $packageRoot 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'
$loader = Join-Path $packageRoot 'runtimes\win-x64\native\WebView2Loader.dll'
$executable = Join-Path $OutputDirectory 'StartupLayoutTests.exe'
$sources = @('MoonReader.cs','LocalLinks.cs','LocalUpdates.cs','SnapCaption.cs','DocumentFiles.cs','EncodingDialog.cs','NativeTheme.cs','ShellIntegration.cs') | ForEach-Object { Join-Path $NativeSourceDirectory $_ }
if (Test-Path -LiteralPath (Join-Path $NativeSourceDirectory 'AiService.cs')) { $sources += Join-Path $NativeSourceDirectory 'AiService.cs' }
$sources += & (Join-Path $PSScriptRoot 'ai-provider-build-inputs.ps1') -NativeSourceDirectory $NativeSourceDirectory
if (Test-Path -LiteralPath (Join-Path $NativeSourceDirectory 'SaveReceipts.cs')) { $sources += Join-Path $NativeSourceDirectory 'SaveReceipts.cs' }
foreach ($outputSource in @('OutputArtifacts.cs','NativeOutput.cs','OutputFileIdentity.cs','OutputDestinationGuard.cs','NativeSources.cs')) { if (Test-Path -LiteralPath (Join-Path $NativeSourceDirectory $outputSource)) { $sources += Join-Path $NativeSourceDirectory $outputSource } }
$sources += Join-Path $projectRoot 'tests\StartupLayoutTests.cs'
& 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /target:exe /platform:x64 /optimize+ /main:StartupLayoutTests "/out:$executable" "/win32manifest:$(Join-Path $PSScriptRoot 'app.manifest')" /reference:System.dll /reference:System.Core.dll /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll /reference:System.Security.dll /reference:System.Xml.dll /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll /reference:Microsoft.VisualBasic.dll "/reference:$core" "/reference:$winforms" $sources
if ($LASTEXITCODE -ne 0) { throw 'Startup layout tests failed to compile.' }
Copy-Item -LiteralPath $core,$winforms,$loader -Destination $OutputDirectory -Force
if ($CompileOnly) { Write-Output $executable; return }
$variant = if ($Baseline) { 'baseline' } else { 'current' }
$mode = if ($OffscreenOnly) { 'offscreen-only' } elseif ($NativeWindowOnly) { 'native-only' } else { 'full' }
& $executable $ResourceDirectory $IndexFile $OutputDirectory $variant $mode
if ($LASTEXITCODE -ne 0) { throw 'Startup layout regression failed; inspect evidence.json and PNGs.' }
Write-Output (Join-Path $OutputDirectory 'evidence.json')
