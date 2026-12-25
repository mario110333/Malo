param(
    [Parameter(Mandatory = $true)]
    [string]$PackageJsonPath,
    [string]$NodePath
)

$ErrorActionPreference = 'Stop'

$package = Get-Content -LiteralPath $PackageJsonPath -Raw | ConvertFrom-Json
$requirement = [string]$package.engines.node
if ($requirement -notmatch '^\s*>=\s*(\d+)\.(\d+)\.(\d+)\s*$') {
    throw "Unsupported package.json engines.node requirement '$requirement'. Expected a minimum version such as >=22.13.0."
}
$minimumVersion = [Version]::new([int]$Matches[1], [int]$Matches[2], [int]$Matches[3])

if (-not [string]::IsNullOrWhiteSpace($NodePath)) {
    if (-not (Test-Path -LiteralPath $NodePath -PathType Leaf)) {
        throw "Node.js executable was not found at -NodePath '$NodePath'."
    }
    $node = (Resolve-Path -LiteralPath $NodePath).ProviderPath
} else {
    $command = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $command) {
        throw "Node.js $requirement is required. Install Node.js and add node.exe to PATH, or pass -NodePath 'C:\path\to\node.exe'."
    }
    $node = $command.Source
}

try {
    $versionOutput = & $node --version 2>&1
    $versionExitCode = $LASTEXITCODE
} catch {
    throw "Unable to query Node.js version at '$node': $($_.Exception.Message)"
}
if ($versionExitCode -ne 0) {
    throw "Node.js --version failed at '$node' (exit $versionExitCode)."
}
$versionText = (($versionOutput | ForEach-Object { [string]$_ }) -join "`n").Trim()
if ($versionText -notmatch '^v?(\d+)\.(\d+)\.(\d+)$') {
    throw "Node.js at '$node' returned an invalid or prerelease version '$versionText'. A stable release satisfying $requirement is required."
}
$nodeVersion = [Version]::new([int]$Matches[1], [int]$Matches[2], [int]$Matches[3])
if ($nodeVersion -lt $minimumVersion) {
    throw "Node.js $nodeVersion at '$node' does not satisfy package.json engines.node '$requirement'. Install Node.js $minimumVersion or newer, or pass -NodePath."
}

Write-Output $node
