$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$fixture = Join-Path $root ('work\shell-integration-test-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixture | Out-Null
$compiler = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$output = Join-Path $fixture 'tests.exe'
& $compiler /nologo /target:exe /platform:x64 /reference:System.dll /reference:System.Web.Extensions.dll "/out:$output" "/resource:$(Join-Path $PSScriptRoot 'shell-integration.json'),Malo.ShellIntegration.json" (Join-Path $PSScriptRoot 'ShellIntegration.cs') (Join-Path $root 'tests\ShellIntegrationTests.cs')
if ($LASTEXITCODE -ne 0) { throw 'Shell integration fixture compilation failed.' }
& $output $fixture
if ($LASTEXITCODE -ne 0) { throw 'Shell integration fixture failed.' }
