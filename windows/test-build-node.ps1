param(
    [string]$EvidenceDirectory
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$resolver = Join-Path $projectRoot 'windows\resolve-node.ps1'
if ([string]::IsNullOrWhiteSpace($EvidenceDirectory)) {
    $EvidenceDirectory = Join-Path $projectRoot 'output\2026-10-07-github-prep\build-portability'
}
$fixtureRoot = Join-Path $EvidenceDirectory ('node fixture ' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixtureRoot -Force | Out-Null
$fixturePackage = Join-Path $fixtureRoot 'package.json'
$fixtureNode = Join-Path $fixtureRoot 'node.exe'
$sourcePath = Join-Path $fixtureRoot 'node.cs'
$csc = Join-Path ([Environment]::GetFolderPath('Windows')) 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$cases = New-Object 'System.Collections.Generic.List[object]'
$originalPath = $env:PATH
$originalOutput = $env:MALO_TEST_NODE_VERSION
$originalExit = $env:MALO_TEST_NODE_EXIT

function Assert-NodeCase {
    param([string]$Name, [scriptblock]$Action, [string]$ExpectedPath, [string]$ExpectedError)
    $actualError = $null
    $actualPath = $null
    try { $actualPath = & $Action } catch { $actualError = $_.Exception.Message }
    if ($ExpectedError) {
        $passed = $null -ne $actualError -and $actualError.Contains($ExpectedError)
    } else {
        $passed = $null -eq $actualError -and $actualPath -eq $ExpectedPath
    }
    $cases.Add([pscustomobject]@{ name = $Name; passed = $passed; result = $actualPath; error = $actualError })
    if (-not $passed) { throw "Node resolution case failed: $Name. Result: $actualPath. Error: $actualError" }
    Write-Output "PASS: $Name"
}

try {
    @'
using System;
class NodeFixture {
    static int Main(string[] args) {
        if (args.Length != 1 || args[0] != "--version") return 6;
        Console.WriteLine(Environment.GetEnvironmentVariable("MALO_TEST_NODE_VERSION"));
        return int.Parse(Environment.GetEnvironmentVariable("MALO_TEST_NODE_EXIT") ?? "0");
    }
}
'@ | Set-Content -LiteralPath $sourcePath -Encoding UTF8
    & $csc /nologo /target:exe "/out:$fixtureNode" $sourcePath
    if ($LASTEXITCODE -ne 0) { throw 'Node fixture compilation failed.' }
    '{"engines":{"node":">=22.13.0"}}' | Set-Content -LiteralPath $fixturePackage -Encoding UTF8
    $env:MALO_TEST_NODE_VERSION = 'v22.13.0'
    $env:MALO_TEST_NODE_EXIT = '0'

    $installedNode = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    Assert-NodeCase 'standard PATH Node.js' { & $resolver -PackageJsonPath (Join-Path $projectRoot 'package.json') } -ExpectedPath $installedNode
    Assert-NodeCase 'explicit executable in a path with spaces takes precedence' { & $resolver -PackageJsonPath $fixturePackage -NodePath $fixtureNode } -ExpectedPath $fixtureNode

    Push-Location $fixtureRoot
    try {
        Assert-NodeCase 'relative explicit executable path' { & $resolver -PackageJsonPath $fixturePackage -NodePath '.\node.exe' } -ExpectedPath $fixtureNode
    } finally { Pop-Location }

    $env:PATH = $fixtureRoot
    Assert-NodeCase 'PATH executable in a path with spaces meets exact minimum' { & $resolver -PackageJsonPath $fixturePackage } -ExpectedPath $fixtureNode
    $env:MALO_TEST_NODE_VERSION = 'v24.0.0'
    Assert-NodeCase 'newer stable major version' { & $resolver -PackageJsonPath $fixturePackage } -ExpectedPath $fixtureNode
    foreach ($oldVersion in @('v22.12.9', 'v22.13.0-rc.1', 'v20.99.0')) {
        $env:MALO_TEST_NODE_VERSION = $oldVersion
        $expectedError = if ($oldVersion.Contains('-')) { 'invalid or prerelease version' } else { 'does not satisfy' }
        Assert-NodeCase "reject $oldVersion" { & $resolver -PackageJsonPath $fixturePackage } -ExpectedError $expectedError
    }

    $env:MALO_TEST_NODE_VERSION = 'unexpected output'
    Assert-NodeCase 'reject malformed version output' { & $resolver -PackageJsonPath $fixturePackage } -ExpectedError 'invalid or prerelease version'
    $env:MALO_TEST_NODE_VERSION = 'v22.13.0'
    $env:MALO_TEST_NODE_EXIT = '7'
    Assert-NodeCase 'reject failed version process' { & $resolver -PackageJsonPath $fixturePackage } -ExpectedError '(exit 7)'
    $env:MALO_TEST_NODE_EXIT = '0'
    Assert-NodeCase 'missing explicit executable never falls back to PATH' { & $resolver -PackageJsonPath $fixturePackage -NodePath (Join-Path $fixtureRoot 'missing.exe') } -ExpectedError 'was not found at -NodePath'
    $env:PATH = ''
    Assert-NodeCase 'missing PATH executable gives install guidance' { & $resolver -PackageJsonPath $fixturePackage } -ExpectedError 'add node.exe to PATH'

    '{"engines":{"node":">=25.1.0"}}' | Set-Content -LiteralPath $fixturePackage -Encoding UTF8
    Assert-NodeCase 'minimum is read from package.json' { & $resolver -PackageJsonPath $fixturePackage -NodePath $fixtureNode } -ExpectedError "'>=25.1.0'"
    '{"engines":{"node":"^22.13.0"}}' | Set-Content -LiteralPath $fixturePackage -Encoding UTF8
    Assert-NodeCase 'unsupported future engine range fails explicitly' { & $resolver -PackageJsonPath $fixturePackage -NodePath $fixtureNode } -ExpectedError 'Unsupported package.json engines.node'
} finally {
    $env:PATH = $originalPath
    $env:MALO_TEST_NODE_VERSION = $originalOutput
    $env:MALO_TEST_NODE_EXIT = $originalExit
    $report = [pscustomobject]@{
        powershellVersion = $PSVersionTable.PSVersion.ToString()
        fixtureDirectory = $fixtureRoot
        resolverSha256 = (Get-FileHash -LiteralPath $resolver -Algorithm SHA256).Hash
        tests = @($cases.ToArray())
    }
    $report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $fixtureRoot 'results.json') -Encoding UTF8
}

Write-Output "Passed $($cases.Count) Node resolution cases. Evidence: $fixtureRoot"
