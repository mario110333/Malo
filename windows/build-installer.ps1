param(
    [Parameter(Mandatory=$true)][string]$Compiler,
    [Parameter(Mandatory=$true)][string]$Bootstrapper,
    [string]$ReleaseDirectory
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'temporary-workspace.ps1')
. (Join-Path $PSScriptRoot 'package-content.ps1')
. (Join-Path $PSScriptRoot 'build-version.ps1')
. (Join-Path $PSScriptRoot 'preview-channel.ps1')
$node = & (Join-Path $PSScriptRoot 'resolve-node.ps1') -PackageJsonPath (Join-Path $root 'package.json')
$identity = Get-MaloPreviewIdentity $root $node
$version = $identity.version
if (!$ReleaseDirectory) { throw 'Specify a fresh preview release under work.' }
$release = (Resolve-Path -LiteralPath $ReleaseDirectory).ProviderPath.TrimEnd('\')
$prefix = (Join-Path $root 'work') + '\'
if (!$release.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid release root.' }
$cursor = $release
while ($cursor.Length -ge ($prefix.Length - 1)) {
    if ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked release root.' }
    $cursor = Split-Path -Parent $cursor
}
Assert-MaloPreviewBuild $release $identity
$manifest = Get-Content -LiteralPath (Join-Path $release 'release-manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$audit = Join-Path (Split-Path -Parent $release) 'installer-audit'
New-Item -ItemType Directory -Path $audit -Force | Out-Null
$output = Join-Path $root "output\installers\Malo-$version-Setup-x64.exe"
if ((Test-Path -LiteralPath $output) -or (Test-Path -LiteralPath ($output+'.sha256'))) { throw 'Select a fresh installer output directory.' }
foreach ($file in 'ISCC.exe','ISCmplr.dll','ISPP.dll') {
    $tool = Join-Path (Split-Path -Parent $Compiler) $file
    $sig = Get-AuthenticodeSignature -LiteralPath $tool
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'O=Pyrsys B\.V\.') { throw "Unexpected Inno tool: $file" }
}
if ((Split-Path -Leaf $Compiler) -ine 'ISCC.exe') { throw 'ISCC.exe required.' }
$signature = Get-AuthenticodeSignature -LiteralPath $Bootstrapper
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') { throw 'A valid Microsoft-signed WebView2 bootstrapper is required.' }
$owner = New-MaloTemporaryDirectory -ProjectRoot $root -Prefix 'installer-payload-' -Category 'installer-payload'
$payload = Join-Path $owner.path 'distribution'
New-Item -ItemType Directory -Path $payload | Out-Null
$succeeded = $false
$failureReason = $null
try {
    # Explicit distribution allowlist: never copy the local update configuration,
    # development docs, user profiles, backup directories, or test fixtures.
    foreach ($name in @('Malo.exe','Malo.ico','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll','release-manifest.json')) {
        Copy-Item -LiteralPath (Join-Path $release $name) -Destination $payload
    }
    New-Item -ItemType Directory -Path (Join-Path $payload 'icons') | Out-Null
    foreach ($name in @('md','txt','docx','pdf','epub','html')) {
        Copy-Item -LiteralPath (Join-Path $release "icons\$name.ico") -Destination (Join-Path $payload 'icons')
    }
    $assets = Join-Path $release 'app'
    if (Get-ChildItem -LiteralPath $assets -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }) { throw 'Linked assets cannot be distributed.' }
    Copy-Item -LiteralPath $assets -Destination (Join-Path $payload 'app') -Recurse
    Copy-MaloInstallerDocuments -ReleaseDirectory $release -Destination $payload
    . (Join-Path $PSScriptRoot 'shell-integration-definition.ps1')
    $associationRegistry = Join-Path $audit 'file-associations.generated.iss'
    Write-MaloInnoRegistration $associationRegistry
    $inventory = @(Get-ChildItem -LiteralPath $payload -Recurse -File | ForEach-Object {
        @{ path = $_.FullName.Substring($payload.Length + 1).Replace('\','/'); bytes = $_.Length; sha256 = (Get-FileHash -LiteralPath $_.FullName).Hash }
    })
    Assert-MaloInstallerPayload -ReleaseDirectory $release -Inventory $inventory
    $inventory | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $payload 'payload-manifest.json') -Encoding UTF8
    $evidencePrefix = $owner.receipt.Substring(0, $owner.receipt.Length - 5)
    Copy-Item -LiteralPath (Join-Path $payload 'payload-manifest.json') -Destination ($evidencePrefix + '-payload-manifest.json')
    $assetList = Join-Path $audit 'installed-assets.txt'
    $chunks = @($inventory | Where-Object { $_.path -cmatch '^app/assets/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]+\.(js|css)$' } | Sort-Object path | ForEach-Object { $_.sha256 + ' ' + ($_.path.Substring(11)) })
    if ($chunks.Count -eq 0) { throw 'No bundled assets.' }
    $chunks | Set-Content -LiteralPath $assetList -Encoding ASCII
    $compilerExit = Invoke-MaloLoggedNativeCommand -Executable $Compiler -Arguments @("/DAppVersion=$version", "/DAssetList=$assetList", "/DExecutableSHA256=$($manifest.executableSha256)", "/DPayloadDir=$payload", "/DAssociationRegistry=$associationRegistry", "/DBootstrapper=$([IO.Path]::GetFullPath($Bootstrapper))", (Join-Path $PSScriptRoot 'installer\MoonReader.iss')) -LogPath ($evidencePrefix + '-compiler.log')
    if ($compilerExit -ne 0) { throw 'Installer compilation failed.' }
    $output = Join-Path $root "output\installers\Malo-$version-Setup-x64.exe"
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($output)
    if ($info.FileVersion.Trim() -ne ($version+'.0') -or $info.ProductVersion.Trim() -ne $version -or ([version]::new($info.FileMajorPart,$info.FileMinorPart,$info.FileBuildPart,$info.FilePrivatePart)).ToString() -ne ($version+'.0')) { throw 'Installer version mismatch.' }
    ((Get-FileHash -LiteralPath $output).Hash + '  ' + (Split-Path -Leaf $output)) | Set-Content -LiteralPath ($output + '.sha256') -Encoding ASCII
    $succeeded = $true
} catch {
    $failureReason = $_.Exception.Message
    throw
} finally {
    $regenerable = @('distribution\app','distribution\icons','distribution\Malo.exe','distribution\Malo.ico','distribution\Microsoft.Web.WebView2.Core.dll','distribution\Microsoft.Web.WebView2.WinForms.dll','distribution\WebView2Loader.dll')
    $lifecycle = Complete-MaloTemporaryDirectory -Owner $owner -Succeeded $succeeded -FailureReason $failureReason -RegenerableOnFailure $regenerable
    if ($succeeded -and $lifecycle.status -ne 'released') { throw "Installer succeeded but payload cleanup was blocked; see $($owner.receipt)" }
}
@{ version=$version; installer=$output; sha256=(Get-FileHash -LiteralPath $output).Hash; bytes=(Get-Item -LiteralPath $output).Length; payload=$payload; payloadStatus=$lifecycle.status; lifecycleReceipt=$owner.receipt } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $audit 'installer-result.json') -Encoding UTF8
Write-Output $output
