# Offline checks on an isolated build. Never start the reader or installer.
param([string]$Build)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'build-version.ps1')
. (Join-Path $PSScriptRoot 'preview-channel.ps1')
$node = & (Join-Path $PSScriptRoot 'resolve-node.ps1') -PackageJsonPath (Join-Path $project 'package.json')
$id = Get-MaloPreviewIdentity $project $node
if (!$Build) {
    $directory = Join-Path $project ('work\windows-dev\' + $id.version)
    $latest = Get-ChildItem -LiteralPath $directory -Directory | Sort-Object Name -Descending | Select-Object -First 1
    $Build = Join-Path $latest.FullName 'Malo'
}
Assert-MaloPreviewBuild $Build $id -Trial
$exe = Join-Path $Build 'Malo-Trial.exe'
$identity = [Reflection.AssemblyName]::GetAssemblyName($exe)
if ($identity.Version.ToString() -ne ($id.version + '.0')) { throw 'Incorrect assembly version.' }
$bytes = [IO.File]::ReadAllBytes($exe)
$utf = [Text.Encoding]::UTF8.GetString($bytes)
if (!$utf.Contains('assemblyIdentity version="' + $id.version + '.0"')) { throw 'Incorrect embedded application manifest.' }
if ([Text.Encoding]::Unicode.GetString($bytes).Contains('update-source.json')) { throw 'Unexpected local update source.' }
$fixture = Join-Path $project ('work\gate-' + [Guid]::NewGuid().ToString('N'))
New-Item -Path $fixture -ItemType Directory | Out-Null
function Test-PreviewRejection([string]$Case, [string]$Reason, [scriptblock]$Action) {
    try { & $Action } catch {
        if ($_.Exception.Message -notlike ("*" + $Reason + "*")) { throw }
        Write-Output "Rejected: $Case"
        return
    }
    throw "Unexpected acceptance: $Case"
}
$manifest = Get-Content -LiteralPath (Join-Path $Build 'release-manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$file = Join-Path $fixture 'release-manifest.json'
function Write-PreviewFixture { $manifest | ConvertTo-Json | Set-Content -LiteralPath $file -Encoding UTF8 }
$manifest.channel = 'development'
Write-PreviewFixture
Test-PreviewRejection 'wrong channel' 'Mismatched preview' { Assert-MaloPreviewBuild $fixture $id -Trial }
$manifest.channel = 'preview'
$manifest.sourceSha256 = ('0' * 64)
Write-PreviewFixture
Test-PreviewRejection 'same version, other source' 'Mismatched preview' { Assert-MaloPreviewBuild $fixture $id -Trial }
$manifest.sourceSha256 = $id.source
Write-PreviewFixture
Test-PreviewRejection 'trial for installer' 'Mismatched preview' { Assert-MaloPreviewBuild $fixture $id }
Test-PreviewRejection 'missing executable' 'Missing build file' { Assert-MaloPreviewBuild $fixture $id -Trial }
'{}' | Set-Content -LiteralPath (Join-Path $fixture 'update-source.json')
Test-PreviewRejection 'local update directory' 'Private state' { Assert-MaloPreviewBuild $fixture $id -Trial }
Test-PreviewRejection 'write to local release' 'Only isolated preview' { & (Join-Path $PSScriptRoot 'build-windows.ps1') -UpdateLocalSource }
Test-PreviewRejection 'unreviewed SDK' 'Unreviewed SDK' { & (Join-Path $PSScriptRoot 'build-windows.ps1') -WebViewVersion 'test' }
Test-PreviewRejection 'private destination' 'Build under work' { & (Join-Path $PSScriptRoot 'build-windows.ps1') -BuildOutputRoot (Join-Path $project 'release') }
Write-Output "Verified isolated preview $($id.version), source $($id.source)"
