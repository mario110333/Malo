$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'installation-preflight.ps1')

# Only compare values. No installer, system state or desktop activity.
foreach ($case in @(
    @('3.0.0', '3.0.0.0', $null, 'allowed'),
    @('3.0.0', '3.0.0.0', '3.0.0.0', 'allowed'),
    @('3.0.0', '3.0.0.0', '2.99.10.0', 'allowed'),
    @('3.10.0', '3.10.0.0', '3.9.99.0', 'allowed'),
    @('3.0.0', '3.0.0.0', '3.0.0.1', 'Downgrades'),
    @('3.0.0', '3.0.0.0', '3.0.1.0', 'Downgrades'),
    @('3.9.99', '3.9.99.0', '3.10.0.0', 'Downgrades'),
    @('2.99.99', '2.99.99.0', '3.0.0.0', 'Downgrades'),
    @('3.0.0', '2.0.0.0', '1.0.0.0', 'does not match'),
    @('3.0', '3.0.0.0', $null, 'does not match')
)) {
    $actual = 'allowed'
    try { Assert-MaloUpgradeVersion $case[0] $case[1] $case[2] }
    catch { $actual = $_.Exception.Message }
    if (-not $actual.Contains($case[3])) { throw "Unexpected version check: $case => $actual" }
    Write-Output "$case => $actual"
}
