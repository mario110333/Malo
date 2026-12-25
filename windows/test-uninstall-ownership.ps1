# Generate the actual Inno declarations without installing, opening keys or touching user data.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'shell-integration-definition.ps1')
$root = Join-Path (Split-Path -Parent $PSScriptRoot) ('work\uninstall-ownership-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
$include = Join-Path $root 'registration.iss'
Write-MaloInnoRegistration $include
$lines = Get-Content -LiteralPath $include -Encoding UTF8
$source = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'installer\MoonReader.iss') -Raw -Encoding UTF8
if ($lines -match 'uninsdelete') { throw 'Unconditional uninstall removal can delete registration owned by another copy.' }
if (@($lines -match 'Result := CheckMaloMachineValue').Count -ne 22) { throw 'Expected 22 machine preflight checks.' }
if (($lines -join ' ') -match 'HKCU|UserChoice|Malo\.(Markdown|Text)|Software\\Malo\\Capabilities') { throw 'Private registration overlap.' }
if ($source -match '(?i)HKCU64|RegDelete|userdesktop|localappdata|userprograms|\[Registry\]' -or
    $source -notmatch 'not IsAdminInstallMode then exit;' -or
    $source -notmatch '--repair-machine-integration' -or $source -notmatch '--unregister-machine-integration') { throw 'Incorrect installation scope.' }
$native = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'ShellIntegration.cs') -Raw
if ($native -notmatch 'E74411A5-5A7B-4966-AF32-8EF915881E60' -or $native -match 'RepairAt\(Registry.CurrentUser') { throw 'Wrong registered identity.' }
Write-Output 'Verified exclusive preview ownership and 22 machine preflight checks.'
