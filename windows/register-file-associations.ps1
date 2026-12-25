param(
    [Parameter(Mandatory = $true)][string]$ExecutablePath,
    [Parameter(Mandatory = $true)][string]$BackupPath,
    [ValidateSet('User','Machine')][string]$Scope = 'User',
    [Microsoft.Win32.RegistryKey]$RegistryRoot = $null
)
$ErrorActionPreference = 'Stop'
$ownedRoot = $null
if ($Scope -eq 'User' -and (!$RegistryRoot -or $RegistryRoot.Name -notmatch '^HKEY_CURRENT_USER\\Software\\MaloAssociationTest-[0-9a-f]{32}$')) { throw 'User scope is only available to isolated fixtures.' }
if ($RegistryRoot -and $Scope -eq 'Machine' -and $RegistryRoot.Name -notmatch '^HKEY_CURRENT_USER\\Software\\MaloAssociationTest-[0-9a-f]{32}\\(MachineView|RollbackView)$') { throw 'Machine registry override must be a unique isolated HKCU fixture; production always uses HKLM64.' }
if (-not $RegistryRoot) {
    if ($Scope -eq 'Machine') {
        $principal = New-Object Security.Principal.WindowsPrincipal ([Security.Principal.WindowsIdentity]::GetCurrent())
        if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Machine integration requires an administrator process; no values were written.' }
        $ownedRoot = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::Registry64)
        $RegistryRoot = $ownedRoot
    } else { $RegistryRoot = [Microsoft.Win32.Registry]::CurrentUser }
}
try {
$exePath = (Resolve-Path -LiteralPath $ExecutablePath).Path
if ((Split-Path -Leaf $exePath) -ne 'Malo.exe') { throw 'Expected a Malo executable.' }
$installPath = Split-Path -Parent $exePath
foreach ($relative in @('Malo.ico', 'icons\md.ico', 'icons\txt.ico')) {
    if (-not (Test-Path -LiteralPath (Join-Path $installPath $relative) -PathType Leaf)) { throw "Missing association resource: $relative" }
}
if (Test-Path -LiteralPath $BackupPath) { throw 'Preserve the existing registration backup; choose a new backup path.' }
$command = '"' + $exePath + '" "%1"'
foreach ($path in @('Software\Classes\MaloPreview.Markdown', 'Software\Classes\MaloPreview.Text', 'Software\Classes\Applications\Malo.exe')) {
    $key = $RegistryRoot.OpenSubKey("$path\shell\open\command")
    if ($key) {
        try { $existingCommand = $key.GetValue('') } finally { $key.Dispose() }
        if ($existingCommand -and -not [string]::Equals($existingCommand, $command, [StringComparison]::OrdinalIgnoreCase)) {
            throw "Malo registration points to another installation; it was preserved: $path"
        }
    }
}
$appPaths = $RegistryRoot.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\App Paths\Malo.exe')
if ($appPaths) {
    try { $existingPath = $appPaths.GetValue('') } finally { $appPaths.Dispose() }
    if ($existingPath -and -not [string]::Equals($existingPath, $exePath, [StringComparison]::OrdinalIgnoreCase)) { throw 'Malo App Paths points to another installation; it was preserved.' }
}
. (Join-Path $PSScriptRoot 'shell-integration-definition.ps1')
$registeredApps = $RegistryRoot.OpenSubKey('Software\RegisteredApplications')
if ($registeredApps) {
    try { $existingCapabilities = $registeredApps.GetValue('MaloPreview') } finally { $registeredApps.Dispose() }
    if ($existingCapabilities -and -not [string]::Equals($existingCapabilities, 'Software\MaloPreview\Capabilities', [StringComparison]::OrdinalIgnoreCase)) { throw 'Malo capabilities belongs to another registration; it was preserved.' }
}
$entries = @(Get-MaloRegistrationEntries $exePath $Scope)
if ($Scope -eq 'Machine') { Test-MaloRegistrationConflicts $entries $RegistryRoot }

# Back up only values this installer owns. Extension defaults, other handlers
# and Explorer\FileExts\UserChoice are never written or removed.
$previous = @()
foreach ($entry in $entries) {
    $key = $RegistryRoot.OpenSubKey($entry.Path)
    $snapshot = [pscustomobject]@{ Path = $entry.Path; Name = $entry.Name; KeyExisted = ($null -ne $key); Existed = $false; Value = $null; Kind = $null }
    if ($key) {
        try {
            if ($key.GetValueNames() -contains $entry.Name) {
                $snapshot.Existed = $true
                $snapshot.Value = $key.GetValue($entry.Name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
                $snapshot.Kind = $key.GetValueKind($entry.Name).ToString()
            }
        } finally { $key.Dispose() }
    }
    $previous += $snapshot
}
$resolvedBackup = [IO.Path]::GetFullPath($BackupPath)
New-Item -ItemType Directory -Path (Split-Path -Parent $resolvedBackup) -Force | Out-Null
@{ scope = $Scope; createdAt = (Get-Date).ToString('o'); executable = $exePath; registryRoot = $RegistryRoot.Name; values = $previous } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $resolvedBackup -Encoding UTF8
try {
    $applied = @()
    for ($index = 0; $index -lt $entries.Count; $index++) {
        $entry = $entries[$index]
        $key = $RegistryRoot.CreateSubKey($entry.Path)

        try {
            if ($entry.Remove) { $key.DeleteValue($entry.Name, $false) }
            else { $key.SetValue($entry.Name, $entry.Value, $entry.Kind) }
        } finally { $key.Dispose() }
        $applied += [pscustomobject]@{ Snapshot = $previous[$index]; Entry = $entry }
    }
    foreach ($entry in $entries) {
        $key = $RegistryRoot.OpenSubKey($entry.Path)
        try {
            if ($entry.Remove) {
                if ($key.GetValueNames() -contains $entry.Name) { throw "Registration removal failed: $($entry.Path) / $($entry.Name)" }
                continue
            }
            $actual = $key.GetValue($entry.Name)
            if ($key.GetValueKind($entry.Name) -ne $entry.Kind -or ($entry.Kind -ne 'None' -and -not [string]::Equals([string]$actual, [string]$entry.Value, [StringComparison]::Ordinal))) {
                throw "Registration verification failed: $($entry.Path) / $($entry.Name)"
            }
        } finally { $key.Dispose() }
    }
} catch {
    [array]::Reverse($applied)
    foreach ($change in $applied) {
        $snapshot = $change.Snapshot
        $entry = $change.Entry
        $key = $RegistryRoot.OpenSubKey($snapshot.Path, $true)
        if (-not $key) { continue }
        try {
            $existsNow = $key.GetValueNames() -contains $entry.Name
            $owned = if ($entry.Remove) { -not $existsNow } else { $existsNow -and $key.GetValueKind($entry.Name) -eq $entry.Kind }
            if ($owned -and -not $entry.Remove) {
                $actual = $key.GetValue($entry.Name)
                $owned = if ($entry.Kind -eq 'None') { @($actual).Count -eq 0 } else { [string]::Equals([string]$actual, [string]$entry.Value, [StringComparison]::Ordinal) }
            }
            if (-not $owned) { Write-Warning "Rollback preserved an externally changed registration: $($entry.Path) / $($entry.Name)"; continue }
            if ($snapshot.Existed) { $key.SetValue($snapshot.Name, $snapshot.Value, [Microsoft.Win32.RegistryValueKind]$snapshot.Kind) }
            else { $key.DeleteValue($snapshot.Name, $false) }
        } finally { $key.Dispose() }
    }
    foreach ($path in @($previous | Where-Object { -not $_.KeyExisted } | Select-Object -ExpandProperty Path -Unique | Sort-Object Length -Descending)) {
        $key = $RegistryRoot.OpenSubKey($path)
        if (-not $key) { continue }
        try { $empty = ($key.ValueCount -eq 0 -and $key.SubKeyCount -eq 0) } finally { $key.Dispose() }
        if ($empty) { $RegistryRoot.DeleteSubKey($path, $false) }
    }
    throw
}
Write-Output "Registered=MaloPreview Scope=$Scope (.md, .markdown, .txt)"
Write-Output "RegistrationBackup=$resolvedBackup"

} finally { if ($ownedRoot) { $ownedRoot.Dispose() } }




