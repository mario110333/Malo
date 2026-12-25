# Kept separate so the upgrade fixture can replace OS boundaries, never bypass
# production administrator/SID checks through an installer parameter.
function Assert-MaloUpgradeIdentity([string]$ExpectedUserSid) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    try {
        if ($identity.User.Value -ne $ExpectedUserSid) { throw 'Upgrade requires the same Windows user SID as the original invocation; no application was closed or modified.' }
        $principal = New-Object Security.Principal.WindowsPrincipal $identity
        if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Machine registration requires an administrator PowerShell for the same Windows user. Re-run with -ExpectedUserSid '$ExpectedUserSid'; no application was closed or modified." }
    } finally { $identity.Dispose() }
}
function Assert-MaloMachineRegistrationOwnership([string]$ExecutablePath) {
    . (Join-Path $PSScriptRoot 'shell-integration-definition.ps1')
    $machineRoot = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::Registry64)
    try { Test-MaloRegistrationConflicts @(Get-MaloRegistrationEntries $ExecutablePath 'Machine') $machineRoot }
    finally { $machineRoot.Dispose() }
}

function Get-MaloUpgradeFileVersion([string]$Path) {
    $file = Get-Item -LiteralPath $Path -Force
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid Malo executable path.' }
    $version = [Diagnostics.FileVersionInfo]::GetVersionInfo($file.FullName).FileVersion
    if ($version -notmatch '^\d+\.\d+\.\d+\.\d+$') { throw 'Cannot verify the Malo executable version. No files were replaced.' }
    return [version]$version
}

function Assert-MaloUpgradeVersion([string]$ReleaseVersion, [version]$ReleaseFileVersion, [version]$InstalledFileVersion) {
    if ($ReleaseVersion -notmatch '^\d+\.\d+\.\d+$' -or $ReleaseFileVersion -ne [version]"$ReleaseVersion.0") {
        throw 'The Malo release version does not match the incoming executable.'
    }
    if ($null -ne $InstalledFileVersion -and $InstalledFileVersion -gt $ReleaseFileVersion) {
        throw "Malo $InstalledFileVersion is newer than $ReleaseVersion. Downgrades are not supported. No files were replaced."
    }
}
