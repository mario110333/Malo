param(
    [string]$WebViewVersion = '1.0.4191.47',
    [string]$NodePath,
    [string]$BuildOutputRoot,
    [switch]$UpdateLocalSource
)

$ErrorActionPreference = 'Stop'

# pnpm can pass a PowerShell 7 module path into Windows PowerShell 5.1.
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1') -Scope Local
$projectRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$windowsRoot = Join-Path $projectRoot 'windows'
. (Join-Path $windowsRoot 'package-content.ps1')
. (Join-Path $windowsRoot 'build-version.ps1')
$packageFilePath = Join-Path $projectRoot 'package.json'
$package = Get-Content -LiteralPath $packageFilePath -Raw -Encoding UTF8 | ConvertFrom-Json
$packageVersion = Get-MaloBuildVersion $package.version
if ($UpdateLocalSource -or $package.maloChannel -cne 'preview') { throw 'Only isolated preview builds are allowed.' }
if ($WebViewVersion -cne '1.0.4191.47') { throw 'Unreviewed SDK version.' }
. (Join-Path $windowsRoot 'preview-channel.ps1')
$trial = [string]::IsNullOrWhiteSpace($BuildOutputRoot)
if ($trial) {
    $BuildOutputRoot = Join-Path $projectRoot ('work\windows-dev\' + $packageVersion + '\' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
    if (Test-Path -LiteralPath $BuildOutputRoot) { throw 'Development output already exists.' }
}
$executableName = if ($trial) { 'Malo-Trial.exe' } else { 'Malo.exe' }
$packageFile = Join-Path $windowsRoot "packages\Microsoft.Web.WebView2.$WebViewVersion.nupkg"
$isolatedRoot = [IO.Path]::GetFullPath($BuildOutputRoot).TrimEnd('\')
$allowedRoot = [IO.Path]::GetFullPath((Join-Path $projectRoot 'work')) + [IO.Path]::DirectorySeparatorChar
if (-not $isolatedRoot.StartsWith($allowedRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Build under work only.' }
if (Test-Path -LiteralPath $isolatedRoot) { throw 'Select an unused build directory.' }
$frontendRoot = Join-Path $isolatedRoot 'frontend'
$releaseRoot = Join-Path $isolatedRoot 'Malo'
$packageRoot = Join-Path $isolatedRoot 'sdk'
foreach ($target in @($frontendRoot, $releaseRoot)) {
    $resolvedTarget = [IO.Path]::GetFullPath($target)
    if (-not $resolvedTarget.StartsWith([IO.Path]::GetFullPath($projectRoot) + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe build output path.' }
    $cursor = $resolvedTarget
    while ($cursor.Length -ge [IO.Path]::GetFullPath($projectRoot).Length) {
        if ((Test-Path -LiteralPath $cursor) -and ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Linked build output path: $cursor" }
        $cursor = Split-Path -Parent $cursor
    }
}
foreach ($target in @($frontendRoot, $releaseRoot)) {
    if ((Test-Path -LiteralPath (Join-Path $target 'UserData')) -or
        (Test-Path -LiteralPath (Join-Path $target 'Malo-Trial.exe'))) { throw 'Refusing to replace a trial or its profile.' }
}
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$node = & (Join-Path $windowsRoot 'resolve-node.ps1') -PackageJsonPath $packageFilePath -NodePath $NodePath
$identity = Get-MaloPreviewIdentity $projectRoot $node
$vite = Join-Path $projectRoot 'node_modules\vite\bin\vite.js'

if (-not (Test-Path -LiteralPath $csc)) { throw 'The Windows C# compiler was not found.' }
if (-not (Test-Path -LiteralPath $vite)) { throw 'Vite is missing. Install the project dependencies first.' }

& $node (Join-Path $windowsRoot 'collect-runtime-licenses.mjs') --check
if ($LASTEXITCODE -ne 0) { throw 'Runtime license verification failed.' }

& $node $vite build --config (Join-Path $projectRoot 'vite.desktop.config.ts') --outDir $frontendRoot --emptyOutDir
if ($LASTEXITCODE -ne 0) { throw 'The desktop interface build failed.' }

$sdkCache = Split-Path -Parent $packageFile
if ((Test-Path -LiteralPath $sdkCache) -and ((Get-Item -LiteralPath $sdkCache -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Linked SDK cache.' }
$download = $null
if (!(Test-Path -LiteralPath $packageFile)) {
    New-Item -ItemType Directory -Path $sdkCache -Force | Out-Null
    $download = Join-Path $isolatedRoot 'webview2.nupkg'
    Invoke-WebRequest -UseBasicParsing -Uri "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/$WebViewVersion" -OutFile $download
    $packageFile = $download
}
if (((Get-Item -LiteralPath $packageFile -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    (Get-FileHash -LiteralPath $packageFile -Algorithm SHA256).Hash -ne 'F492BBF547D0DA329553B6727435B677579B1E9F91CC9E4A1AD029366D5F23D0') { throw 'Unexpected WebView2 SDK bytes.' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::ExtractToDirectory($packageFile, $packageRoot)
# The native test scripts use this NuGet layout. Builds always use the fresh extraction.
$nativeTestSdk = Join-Path $sdkCache "Microsoft.Web.WebView2.$WebViewVersion"
if (!(Test-Path -LiteralPath $nativeTestSdk)) {
    [IO.Compression.ZipFile]::ExtractToDirectory($packageFile, $nativeTestSdk)
}
if ($download) { Copy-Item -LiteralPath $download -Destination (Join-Path $sdkCache "Microsoft.Web.WebView2.$WebViewVersion.nupkg") }

$expectedRelease = [IO.Path]::GetFullPath($releaseRoot)
if ([IO.Path]::GetFullPath($releaseRoot) -ne $expectedRelease -or -not $expectedRelease.StartsWith([IO.Path]::GetFullPath($projectRoot) + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe release path.' }
$cursor = $expectedRelease
while ($cursor.Length -ge [IO.Path]::GetFullPath($projectRoot).Length) {
    if ((Test-Path -LiteralPath $cursor) -and ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Linked release path: $cursor" }
    $cursor = Split-Path -Parent $cursor
}
if (Test-Path -LiteralPath $releaseRoot) { throw 'Build directory already exists.' }
New-Item -ItemType Directory -Path $releaseRoot -Force | Out-Null

$core = Join-Path $packageRoot 'lib\net462\Microsoft.Web.WebView2.Core.dll'
$winforms = Join-Path $packageRoot 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'
$loader = Join-Path $packageRoot 'runtimes\win-x64\native\WebView2Loader.dll'
$icon = Join-Path $windowsRoot 'assets\Malo.ico'
$fileIcons = @('md','txt','docx','pdf','epub','html') | ForEach-Object { Join-Path $windowsRoot "assets\file-icons\$_.ico" }
$output = Join-Path $releaseRoot $executableName

foreach ($required in (@($core, $winforms, $loader, $icon) + $fileIcons)) {
    if (-not (Test-Path -LiteralPath $required)) { throw "Required build file is missing: $required" }
}

$nativeManifest = Join-Path $isolatedRoot 'app.manifest'
$xml = Get-Content -LiteralPath (Join-Path $windowsRoot 'app.manifest') -Raw -Encoding UTF8
if (!$xml.Contains('version="0.0.0.0"')) { throw 'Invalid manifest template.' }
$xml.Replace('version="0.0.0.0"', ('version="' + $packageVersion + '.0"')) | Set-Content -LiteralPath $nativeManifest -Encoding UTF8
$compilerArguments = @(
    '/nologo',
    '/target:winexe',
    '/platform:x64',
    '/optimize+',
    "/out:$output",
    "/win32icon:$icon",
    "/win32manifest:$nativeManifest",
    "/resource:$(Join-Path $windowsRoot 'shell-integration.json'),Malo.ShellIntegration.json",
    "/resource:$(Join-Path $windowsRoot 'StartupRaster.js'),Malo.StartupRaster.js",
    '/reference:System.dll',
    '/reference:System.Drawing.dll',
    '/reference:System.Windows.Forms.dll',
    '/reference:System.Web.Extensions.dll',
    '/reference:System.Security.dll',
    '/reference:System.Xml.dll',
    '/reference:System.IO.Compression.dll',
    '/reference:System.IO.Compression.FileSystem.dll',
    '/reference:Microsoft.VisualBasic.dll',
    "/reference:$core",
    "/reference:$winforms",
    (Join-Path $windowsRoot 'MoonReader.cs'),
    (Join-Path $windowsRoot 'LocalLinks.cs'),
    (Join-Path $windowsRoot 'AiService.cs'),
    (Join-Path $windowsRoot 'DocumentFiles.cs'),
    (Join-Path $windowsRoot 'OutputArtifacts.cs'),
    (Join-Path $windowsRoot 'NativeOutput.cs'),
    (Join-Path $windowsRoot 'OutputFileIdentity.cs'),
    (Join-Path $windowsRoot 'OutputDestinationGuard.cs'),
    (Join-Path $windowsRoot 'NativeSources.cs'),
    (Join-Path $windowsRoot 'SaveReceipts.cs'),
    (Join-Path $windowsRoot 'EncodingDialog.cs'),
    (Join-Path $windowsRoot 'NativeTheme.cs'),
    (Join-Path $windowsRoot 'LocalUpdates.cs'),
    (Join-Path $windowsRoot 'ShellIntegration.cs'),
    (Join-Path $windowsRoot 'SnapCaption.cs')
)

$compilerArguments += & (Join-Path $windowsRoot 'ai-provider-build-inputs.ps1') -NativeSourceDirectory $windowsRoot
$versionSource = New-MaloVersionSource $packageVersion
try {
    & $csc $compilerArguments $versionSource
    if ($LASTEXITCODE -ne 0) { throw 'The Windows executable build failed.' }
} finally { Remove-Item -LiteralPath $versionSource }

Copy-Item -LiteralPath $core, $winforms, $loader, $icon -Destination $releaseRoot -Force
New-Item -ItemType Directory -Path (Join-Path $releaseRoot 'icons') -Force | Out-Null
Copy-Item -LiteralPath $fileIcons -Destination (Join-Path $releaseRoot 'icons')
Copy-Item -LiteralPath $frontendRoot -Destination (Join-Path $releaseRoot 'app') -Recurse -Force
# A historical Node-only OCR lookup returned HTTP 404. Keep the source receipt
# for the audit, never ship the generated copy as a license.
$receipt = Join-Path $releaseRoot 'app\ocr\v7-fast\licenses\tr46\LICENSE.md.http-error.json'
if (Test-Path -LiteralPath $receipt -PathType Leaf) { Remove-Item -LiteralPath $receipt }
Copy-MaloUserPackageContent -ProjectRoot $projectRoot -Destination $releaseRoot -WebViewSdkDirectory $packageRoot -Trial:$trial
$metadata = [Diagnostics.FileVersionInfo]::GetVersionInfo($output)
$current = Get-Content -LiteralPath $packageFilePath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($packageVersion -ne $metadata.ProductVersion -or $metadata.FileVersion -ne "$packageVersion.0" -or
    $current.version -ne $packageVersion -or $current.maloChannel -ne $package.maloChannel) {
    throw 'Package and Windows versions differ or the version changed during build.'
}
if ((Get-MaloPreviewIdentity $projectRoot $node).source -cne $identity.source) { throw 'Build inputs changed during compilation.' }
$releaseInfo = @{ sourceSha256 = $identity.source; product = 'Malo'; developer = 'malioe'; version = $packageVersion; channel = $package.maloChannel; executable = $executableName; builtAt = (Get-Date).ToString('o'); executableSha256 = (Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash }
if ($trial) { $releaseInfo['freshTrialProfile'] = 'WebView2-Local' }
$releaseInfo | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $releaseRoot 'release-manifest.json') -Encoding UTF8

Write-MaloPackageContentManifest -Destination $releaseRoot
Assert-MaloPreviewBuild -Directory $releaseRoot -Identity $identity -Trial:$trial

if ($trial) { Write-Output $output } else { Write-Output $releaseRoot }
