$ErrorActionPreference = 'Stop'
$testName = 'MaloAssociationTest-' + [Guid]::NewGuid().ToString('N')
$rootPath = 'Software\' + $testName
$registryRoot = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($rootPath)
$fixturePath = Join-Path (Split-Path -Parent $PSScriptRoot) ('work\' + $testName + ' space ' + [char]0x9A6C + [char]0x6D1B)
function Assert($condition, [string]$message) { if (-not $condition) { throw $message } }
function Read-Value([string]$path, [string]$name = '') {
    $key = $registryRoot.OpenSubKey($path)
    if (-not $key) { return $null }
    try { return $key.GetValue($name) } finally { $key.Dispose() }
}
try {
    New-Item -ItemType Directory -Path (Join-Path $fixturePath 'icons') -Force | Out-Null
    foreach ($relative in @('Malo.exe', 'Malo.ico', 'icons\md.ico', 'icons\txt.ico')) { Set-Content -LiteralPath (Join-Path $fixturePath $relative) -Value 'fixture' }
    $exePath = Join-Path $fixturePath 'Malo.exe'
    $key = $registryRoot.CreateSubKey('Software\Classes\.md')
    $key.SetValue('', 'Other.Markdown'); $key.Dispose()
    $key = $registryRoot.CreateSubKey('Software\Classes\.md\OpenWithProgids')
    $key.SetValue('Other.Markdown', ''); $key.Dispose()
    $key = $registryRoot.CreateSubKey('Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.md\UserChoice')
    $key.SetValue('ProgId', 'Other.Markdown'); $key.SetValue('Hash', 'fixture-preserve'); $key.Dispose()
    $key = $registryRoot.CreateSubKey('Software\RegisteredApplications')
    $key.SetValue('Other', 'Software\Other\Capabilities'); $key.Dispose()
    $key = $registryRoot.CreateSubKey('Software\Classes\Applications\Malo.exe')
    $key.SetValue('NoOpenWith', 'legacy-exclusion'); $key.Dispose()
    $helper = Join-Path $PSScriptRoot 'register-file-associations.ps1'
    & $helper -ExecutablePath $exePath -BackupPath (Join-Path $fixturePath 'before.json') -RegistryRoot $registryRoot
    foreach ($extension in @('.md', '.markdown', '.txt')) {
        $progId = Read-Value 'Software\MaloPreview\Capabilities\FileAssociations' $extension
        Assert ($progId -eq $(if ($extension -eq '.txt') { 'MaloPreview.Text' } else { 'MaloPreview.Markdown' })) "Missing supported type: $extension"
        Assert ((Read-Value "Software\Classes\$progId\shell\open\command") -eq ('"' + $exePath + '" "%1"')) 'Spaces / Unicode were not preserved in the launch command.'
        Assert ((Read-Value 'Software\Classes\Applications\Malo.exe\SupportedTypes' $extension) -eq '') 'Open-with support missing.'
    }
    Assert ((Read-Value 'Software\RegisteredApplications' 'MaloPreview') -eq 'Software\MaloPreview\Capabilities') 'Default-app candidate missing.'
    Assert ((Read-Value 'Software\Microsoft\Windows\CurrentVersion\App Paths\Malo.exe') -eq $exePath) 'App Paths lookup missing.'
    Assert ((Read-Value 'Software\Classes\MaloPreview.Markdown\DefaultIcon') -eq ('"' + (Join-Path $fixturePath 'icons\md.ico') + '",0')) 'Markdown document icon missing.'
    Assert ((Read-Value 'Software\Classes\MaloPreview.Text\DefaultIcon') -eq ('"' + (Join-Path $fixturePath 'icons\txt.ico') + '",0')) 'Text document icon missing.'
    foreach ($handler in @(@('MaloPreview.Markdown', 'Malo Preview (Markdown)'), @('MaloPreview.Text', 'Malo Preview (Text)'))) {
        Assert ((Read-Value ('Software\Classes\' + $handler[0] + '\Application') 'ApplicationName') -eq $handler[1]) 'Per-format chooser identity missing.'
        Assert ((Read-Value ('Software\Classes\' + $handler[0] + '\Application') 'ApplicationIcon') -eq ('"' + (Join-Path $fixturePath 'Malo.ico') + '",0')) 'Chooser app icon differs from branding.'
    }
    Assert ((Read-Value 'Software\Classes\Applications\Malo.exe\DefaultIcon') -eq (Read-Value 'Software\Classes\MaloPreview.Markdown\DefaultIcon')) 'Generic selection still uses the app logo.'
    Assert ($null -eq (Read-Value 'Software\Classes\Applications\Malo.exe' 'NoOpenWith')) 'Legacy exclusion still hides Malo from the system chooser.'
    $savedRegistration = Get-Content -LiteralPath (Join-Path $fixturePath 'before.json') -Raw | ConvertFrom-Json
    Assert (($savedRegistration.values | Where-Object { $_.Name -eq 'NoOpenWith' }).Value -eq 'legacy-exclusion') 'Removed exclusion was not backed up.'
    Assert ((Read-Value 'Software\MaloPreview\Capabilities' 'ApplicationIcon') -eq ('"' + (Join-Path $fixturePath 'Malo.ico') + '",0')) 'Application branding icon changed.'
    Assert ((Read-Value 'Software\Classes\.md') -eq 'Other.Markdown') 'Extension default changed.'
    Assert ((Read-Value 'Software\Classes\.md\OpenWithProgids' 'Other.Markdown') -eq '') 'Another handler was removed.'
    Assert ((Read-Value 'Software\RegisteredApplications' 'Other') -eq 'Software\Other\Capabilities') 'Another app registration changed.'
    Assert ((Read-Value 'Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.md\UserChoice' 'Hash') -eq 'fixture-preserve') 'UserChoice changed.'
    & $helper -ExecutablePath $exePath -BackupPath (Join-Path $fixturePath 'repeat.json') -RegistryRoot $registryRoot
    $appPathsKey = $registryRoot.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\App Paths\Malo.exe', $true)
    $appPathsKey.SetValue('', 'C:\Other\Malo.exe'); $appPathsKey.Dispose()
    $rejected = $false
    try { & $helper -ExecutablePath $exePath -BackupPath (Join-Path $fixturePath 'app-paths-conflict.json') -RegistryRoot $registryRoot } catch { $rejected = $true }
    Assert $rejected 'Foreign App Paths was overwritten.'
    Assert ((Read-Value 'Software\Microsoft\Windows\CurrentVersion\App Paths\Malo.exe') -eq 'C:\Other\Malo.exe') 'Conflicting lookup was not preserved.'
    $appPathsKey = $registryRoot.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\App Paths\Malo.exe', $true)
    $appPathsKey.SetValue('', $exePath); $appPathsKey.Dispose()
    $appsKey = $registryRoot.OpenSubKey('Software\RegisteredApplications', $true)
    $appsKey.SetValue('MaloPreview', 'Software\Foreign\Capabilities'); $appsKey.Dispose()
    $rejected = $false
    try { & $helper -ExecutablePath $exePath -BackupPath (Join-Path $fixturePath 'capabilities-conflict.json') -RegistryRoot $registryRoot } catch { $rejected = $true }
    Assert $rejected 'Foreign capabilities was overwritten.'
    Assert ((Read-Value 'Software\RegisteredApplications' 'MaloPreview') -eq 'Software\Foreign\Capabilities') 'Foreign capabilities was not preserved.'
    $appsKey = $registryRoot.OpenSubKey('Software\RegisteredApplications', $true)
    $appsKey.SetValue('MaloPreview', 'Software\MaloPreview\Capabilities'); $appsKey.Dispose()
    $key = $registryRoot.CreateSubKey('Software\Classes\MaloPreview.Markdown\shell\open\command')
    $key.SetValue('', '"C:\Other\Malo.exe" "%1"'); $key.Dispose()
    $rejected = $false
    try { & $helper -ExecutablePath $exePath -BackupPath (Join-Path $fixturePath 'conflict.json') -RegistryRoot $registryRoot } catch { $rejected = $true }
    Assert $rejected 'Another installation was overwritten.'
    Assert ((Read-Value 'Software\Classes\MaloPreview.Markdown\shell\open\command') -eq '"C:\Other\Malo.exe" "%1"') 'Conflicting command was not preserved.'
    Assert (-not (Test-Path -LiteralPath (Join-Path $fixturePath 'conflict.json'))) 'Conflict was not rejected before writing.'
    $key = $registryRoot.OpenSubKey('Software\Classes\MaloPreview.Markdown\shell\open\command', $true)
    $key.SetValue('', '"' + $exePath + '" "%1"'); $key.Dispose()
    $readOnlyRoot = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($rootPath)
    $rejected = $false
    try { & $helper -ExecutablePath $exePath -BackupPath (Join-Path $fixturePath 'read-only.json') -RegistryRoot $readOnlyRoot } catch { $rejected = $true } finally { $readOnlyRoot.Dispose() }
    Assert $rejected 'Read-only registry did not stop registration.'
    Assert ((Read-Value 'Software\Classes\MaloPreview.Markdown\shell\open\command') -eq ('"' + $exePath + '" "%1"')) 'Failure changed registration.'
    . (Join-Path $PSScriptRoot 'shell-integration-definition.ps1')
    $generated = Join-Path $fixturePath 'registration.iss'
    Write-MaloInnoRegistration $generated
    $inno = Get-Content -LiteralPath $generated -Raw
    Assert ($inno.Contains('"{app}\Malo.exe" "%1"') -and !$inno.Contains('App Paths')) 'Installer scope or executable changed.'
    Assert (-not $inno.Contains('UserChoice')) 'Installer writes protected default choices.'
    Assert ($inno.Contains('"{app}\icons\md.ico",0')) 'Installer icon quoting changed.'
    $machineRoot = $registryRoot.CreateSubKey('MachineView')
    try {
        $machineEntries = @(Get-MaloRegistrationEntries $exePath 'Machine')
        Assert ($machineEntries.Count -eq 22) 'Machine scope differs from the approved 22 values.'
        Assert (@($machineEntries | Where-Object { $_.Remove -or $_.Path -match 'Applications\\Malo.exe|App Paths|UserChoice' }).Count -eq 0) 'Machine scope contains a forbidden value.'
        & $helper -ExecutablePath $exePath -BackupPath (Join-Path $fixturePath 'machine-before.json') -Scope Machine -RegistryRoot $machineRoot
        & $helper -ExecutablePath $exePath -BackupPath (Join-Path $fixturePath 'machine-repeat.json') -Scope Machine -RegistryRoot $machineRoot
        $machineBackup = Get-Content -LiteralPath (Join-Path $fixturePath 'machine-before.json') -Raw | ConvertFrom-Json
        Assert ($machineBackup.scope -eq 'Machine' -and $machineBackup.values.Count -eq 22) 'Machine backup scope is wrong.'
        $foreignKey = $machineRoot.OpenSubKey('Software\MaloPreview\Capabilities', $true)
        $foreignKey.SetValue('ApplicationIcon', 'C:\Other\Malo.ico,0'); $foreignKey.Dispose()
        $rejected = $false
        try { & $helper -ExecutablePath $exePath -BackupPath (Join-Path $fixturePath 'machine-conflict.json') -Scope Machine -RegistryRoot $machineRoot } catch { $rejected = $true }
        Assert ($rejected -and -not (Test-Path -LiteralPath (Join-Path $fixturePath 'machine-conflict.json'))) 'Machine conflict was not rejected before backup/writes.'
        $foreignKey = $machineRoot.OpenSubKey('Software\MaloPreview\Capabilities')
        try { Assert ($foreignKey.GetValue('ApplicationIcon') -eq 'C:\Other\Malo.ico,0') 'Conflicting machine value changed.' } finally { $foreignKey.Dispose() }
        Assert ((Read-Value 'Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.md\UserChoice' 'Hash') -eq 'fixture-preserve') 'Machine registration changed user defaults.'
    } finally { $machineRoot.Dispose() }
    $registryRoot.DeleteSubKeyTree('MachineView')
    # A write failure after earlier entries were applied must restore them.
    $rollbackRoot = $registryRoot.CreateSubKey('RollbackView')
    try {
        $blockedKey = $rollbackRoot.CreateSubKey('Software\Classes\MaloPreview.Text')
        $originalSecurity = $blockedKey.GetAccessControl()
        $restrictedSecurity = $blockedKey.GetAccessControl()
        $rule = New-Object Security.AccessControl.RegistryAccessRule ([Security.Principal.WindowsIdentity]::GetCurrent().User), ([Security.AccessControl.RegistryRights]::SetValue), ([Security.AccessControl.AccessControlType]::Deny)
        $restrictedSecurity.AddAccessRule($rule)
        $blockedKey.SetAccessControl($restrictedSecurity)
        $rejected = $false
        try { & $helper -ExecutablePath $exePath -BackupPath (Join-Path $fixturePath 'machine-rollback.json') -Scope Machine -RegistryRoot $rollbackRoot } catch { $rejected = $true }
        finally { $restrictedSecurity.RemoveAccessRuleSpecific($rule); $blockedKey.SetAccessControl($restrictedSecurity); $blockedKey.Dispose() }
        Assert $rejected 'Injected mid-transaction machine write failure was ignored.'
        foreach ($entry in @(Get-MaloRegistrationEntries $exePath 'Machine')) {
            $key = $rollbackRoot.OpenSubKey($entry.Path)
            if ($key) { try { Assert ($key.GetValueNames() -notcontains $entry.Name) 'Machine rollback left an applied value.' } finally { $key.Dispose() } }
        }
    } finally { $rollbackRoot.Dispose() }
    $registryRoot.DeleteSubKeyTree('RollbackView')
    Assert (!$inno.Contains('Root:') -and !$inno.Contains('HKCU')) 'Installer must delegate registry writes.'
    Assert (@($inno -split '\r?\n' | Where-Object { $_ -like '*Result := CheckMaloMachineValue(*' }).Count -eq 22) 'Incomplete machine preflight.'
    Assert ($inno.Contains('function GeneratedMachineRegistrationConflict')) 'Inno preflight is missing.'
    # Scope tags fail closed for an omitted, foreign or duplicated machine item.
    $definitionFixture = Join-Path $fixturePath 'definition-fixture'
    New-Item -ItemType Directory -Path $definitionFixture | Out-Null
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'shell-integration-definition.ps1') -Destination $definitionFixture
    $originalDefinition = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'shell-integration.json') -Raw
    foreach ($invalid in @('missing','foreign','duplicate')) {
        $data = $originalDefinition | ConvertFrom-Json
        if ($invalid -eq 'missing') { $data.entries[0].Machine = $false }
        if ($invalid -eq 'foreign') { ($data.entries | Where-Object { $_.Path -like '*App Paths*' }) | Add-Member -NotePropertyName Machine -NotePropertyValue $true -Force }
        if ($invalid -eq 'duplicate') { $data.entries += $data.entries[0] }
        $data | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $definitionFixture 'shell-integration.json') -Encoding UTF8
        $rejected = $false
        try { & { . (Join-Path $definitionFixture 'shell-integration-definition.ps1'); @(Get-MaloRegistrationEntries $exePath 'Machine') | Out-Null } } catch { $rejected = $true }
        Assert $rejected "Unsafe machine definition accepted: $invalid"
    }

    Write-Output 'PASS: machine 22-value scope, repeat/conflict/rollback and generator ownership protection, malformed scope rejection, shared per-format registration and Inno generation, App Paths, icons, quoted space/Unicode paths, unchanged defaults/UserChoice/other apps, repeat registration, command/App Paths conflict rejection, read-only failure protection.'
} finally {
    $registryRoot.Dispose()
    # Delete only the unique registry fixture created by this test.
    [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($rootPath, $false)
}





