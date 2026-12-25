# Shared, bounded registration data for local installation and Inno generation.
function Get-MaloRegistrationEntries([string]$ExecutablePath, [ValidateSet('User','Machine')][string]$Scope = 'User') {
    $definitionPath = Join-Path $PSScriptRoot 'shell-integration.json'
    if ((Get-Item -LiteralPath $definitionPath).Length -gt 65536) { throw 'Invalid integration definition.' }
    $definition = Get-Content -LiteralPath $definitionPath -Raw | ConvertFrom-Json
    if ($definition.schemaVersion -ne 1 -or $definition.product -ne 'Malo' -or $definition.executable -ne 'Malo.exe' -or $definition.registeredName -ne 'MaloPreview') { throw 'Invalid integration identity.' }
    $directory = Split-Path -Parent $ExecutablePath
    $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    $allowed = '^Software\\(Classes\\(MaloPreview\.(Markdown|Text)(\\(DefaultIcon|Application|shell\\open\\command))?|Applications\\Malo\.exe(\\(DefaultIcon|shell\\open\\command|SupportedTypes))?|\.(md|markdown|txt)\\OpenWithProgids)|MaloPreview\\Capabilities(\\FileAssociations)?|RegisteredApplications|Microsoft\\Windows\\CurrentVersion\\App Paths\\Malo\.exe)$'
    $machineExpected = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    foreach ($progId in @('MaloPreview.Markdown','MaloPreview.Text')) {
        foreach ($suffix in @('','\DefaultIcon','\shell\open\command')) { [void]$machineExpected.Add("Software\Classes\$progId$suffix|") }
        foreach ($name in @('ApplicationName','ApplicationIcon','ApplicationCompany')) { [void]$machineExpected.Add("Software\Classes\$progId\Application|$name") }
    }
    foreach ($extension in @('.md','.markdown','.txt')) {
        $progId = if ($extension -eq '.txt') { 'MaloPreview.Text' } else { 'MaloPreview.Markdown' }
        [void]$machineExpected.Add("Software\Classes\$extension\OpenWithProgids|$progId")
        [void]$machineExpected.Add("Software\MaloPreview\Capabilities\FileAssociations|$extension")
    }
    foreach ($name in @('ApplicationName','ApplicationDescription','ApplicationIcon')) { [void]$machineExpected.Add("Software\MaloPreview\Capabilities|$name") }
    [void]$machineExpected.Add('Software\RegisteredApplications|MaloPreview')
    $machineSeen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    foreach ($candidate in $definition.entries) {
        if ($candidate.Machine) {
            if ($candidate.Machine -isnot [bool] -or -not $machineExpected.Contains($candidate.Path + '|' + $candidate.Name) -or $candidate.Remove) { throw 'Invalid machine integration entry.' }
            [void]$machineSeen.Add($candidate.Path + '|' + $candidate.Name)
        }
    }
    if ($Scope -eq 'Machine' -and -not $machineSeen.SetEquals($machineExpected)) { throw 'Machine integration must contain exactly the approved 22 entries.' }
    foreach ($entry in $definition.entries) {
        if ($entry.Machine) {
            if ($entry.Machine -isnot [bool] -or -not $machineExpected.Contains($entry.Path + '|' + $entry.Name) -or $entry.Remove) { throw 'Invalid machine integration entry.' }
            [void]$machineSeen.Add($entry.Path + '|' + $entry.Name)
        }
        if ($entry.Path -notmatch $allowed -or $null -eq $entry.Name -or -not $seen.Add($entry.Path + '|' + $entry.Name)) { throw 'Invalid or duplicate integration entry.' }
        if ($entry.Path -eq 'Software\RegisteredApplications' -and $entry.Name -ne 'MaloPreview') { throw 'Foreign application registration.' }
        if ($entry.Path -match '\\OpenWithProgids$' -and $entry.Name -notin @('MaloPreview.Markdown','MaloPreview.Text')) { throw 'Foreign format registration.' }
        if ($Scope -eq 'Machine' -and -not $entry.Machine) { continue }
        if ($entry.Remove) {
            if ($entry.Path -ne 'Software\Classes\Applications\Malo.exe' -or $entry.Name -ne 'NoOpenWith') { throw 'Invalid integration removal.' }
            [pscustomobject]@{ Path = $entry.Path; Name = $entry.Name; Remove = $true }
        } else {
            if ($entry.Kind -notin @('String','None') -or (($entry.Kind -eq 'None') -ne ($entry.Path -match '\\OpenWithProgids$'))) { throw 'Invalid integration value type.' }
            $value = [byte[]]@()
            if ($entry.Kind -ne 'None') { $value = ([string]$entry.Value).Replace('@EXE@',$ExecutablePath).Replace('@APP@',$directory) }
            [pscustomobject]@{ Path = $entry.Path; Name = $entry.Name; Value = $value; Kind = [Microsoft.Win32.RegistryValueKind]$entry.Kind }
        }
    }
}

function Test-MaloRegistrationConflicts($Entries, [Microsoft.Win32.RegistryKey]$RegistryRoot) {
    foreach ($entry in $Entries) {
        if ($entry.Remove) { continue }
        $key = $RegistryRoot.OpenSubKey($entry.Path)
        if (-not $key) { continue }
        try {
            if ($key.GetValueNames() -notcontains $entry.Name) { continue }
            $actual = $key.GetValue($entry.Name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            $matches = $key.GetValueKind($entry.Name) -eq $entry.Kind
            if ($entry.Kind -eq 'None') { $matches = $matches -and @($actual).Count -eq 0 }
            else { $matches = $matches -and [string]::Equals([string]$actual, [string]$entry.Value, [StringComparison]::OrdinalIgnoreCase) }
            if (-not $matches) { throw "Malo registration conflict; existing value was preserved: $($entry.Path) / $($entry.Name)" }
        } finally { $key.Dispose() }
    }
}

function Write-MaloInnoRegistration([string]$OutputPath) {
    $lines = @('// Generated from windows/shell-integration.json. Do not edit.')
    $lines += @('function GeneratedMachineRegistrationConflict: String;', 'begin', '  Result := '''';')
    foreach ($entry in @(Get-MaloRegistrationEntries '{app}\Malo.exe' 'Machine')) {
        $path = $entry.Path.Replace("'","''")
        $name = $entry.Name.Replace("'","''")
        $value = if ($entry.Kind -eq 'None') { '' } else { ([string]$entry.Value).Replace("'","''") }
        $kind = if ($entry.Kind -eq 'None') { 0 } else { 1 }
        $lines += "  Result := CheckMaloMachineValue('$path', '$name', ExpandConstant('$value'), $kind);"
        $lines += '  if Result <> '''' then exit;'
    }
    $lines += 'end;'
    $lines | Set-Content -LiteralPath $OutputPath -Encoding UTF8
}




