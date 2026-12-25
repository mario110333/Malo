param([string]$ExePath = (Join-Path (Split-Path -Parent $PSScriptRoot) 'work\staging\Malo\Malo.exe'))
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System.Reflection;
using System.Windows.Forms;
public static class IntegrationCloseProbe {
    public static bool Raise(Form form) {
        var args = new FormClosingEventArgs(CloseReason.UserClosing, false);
        typeof(Form).GetMethod("OnFormClosing", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] { args });
        return args.Cancel;
    }
}
'@
$root = Split-Path -Parent $PSScriptRoot
$fixture = Join-Path $root ('work\integration-close-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixture | Out-Null
$assembly = [Reflection.Assembly]::LoadFrom([IO.Path]::GetFullPath($ExePath))
$type = $assembly.GetType('ReaderForm')
$flags = [Reflection.BindingFlags]'Instance,NonPublic'
$constructor = $type.GetConstructor($flags, $null, [type[]]@([Collections.Generic.IEnumerable[string]],[string],[string],[bool]), $null)
$arguments = New-Object object[] 4
$arguments[0] = [string[]]@()
$arguments[1] = [string]$fixture
$arguments[2] = [string](Join-Path (Split-Path $ExePath) 'app')
$arguments[3] = [bool]$false
$form = $constructor.Invoke($arguments)
try {
    $type.GetField('repairingShellIntegration',$flags).SetValue($form,$true)
    $cancelled = [IntegrationCloseProbe]::Raise($form)
    if (-not $cancelled -or -not $type.GetField('closeAfterShellIntegration',$flags).GetValue($form)) { throw 'Close did not wait for the registry transaction.' }
    if (Test-Path -LiteralPath (Join-Path $fixture 'window.json')) { throw 'Close touched the profile before repair completed.' }
    $type.GetField('repairingShellIntegration',$flags).SetValue($form,$false)
    $cancelled = [IntegrationCloseProbe]::Raise($form)
    if ($cancelled -or -not (Test-Path -LiteralPath (Join-Path $fixture 'window.json'))) { throw 'Normal close did not resume after the transaction.' }
    Write-Output 'PASS: repair defers user close; no premature profile write; normal close resumes after the transaction. Isolated profile, no WebView shown or registry changed.'
} finally { $form.Dispose() }
