param(
    [Parameter(Mandatory = $true)][string]$ExecutablePath,
    [string]$ShortcutPath
)
$ErrorActionPreference = 'Stop'

if (-not ('MaloShell.IconNotifications' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace MaloShell {
    public static class IconNotifications {
        [DllImport("shell32.dll", CharSet = CharSet.Unicode, EntryPoint = "SHChangeNotify")]
        private static extern void Notify(int eventId, uint flags, string path, IntPtr unused);
        public static void Changed(string path) { Notify(0x2000, 0x1005, path, IntPtr.Zero); }
        public static void IconsChanged() { Notify(0x08000000, 0x1000, null, IntPtr.Zero); }
    }
}
'@
}
$resolvedExecutable = (Resolve-Path -LiteralPath $ExecutablePath).Path
if ((Split-Path -Leaf $resolvedExecutable) -ne 'Malo.exe') { throw 'Expected a Malo executable.' }
$iconPath = Join-Path (Split-Path -Parent $resolvedExecutable) 'Malo.ico'
if (-not (Test-Path -LiteralPath $iconPath)) { throw 'The Malo application icon is missing.' }
# Invalidate Shell image caches after replacing an icon at the same path.
# This notification does not change file associations or user defaults.
[MaloShell.IconNotifications]::IconsChanged()
[MaloShell.IconNotifications]::Changed($resolvedExecutable)
[MaloShell.IconNotifications]::Changed($iconPath)
foreach ($name in @('md', 'txt')) {
    $documentIcon = Join-Path (Split-Path -Parent $resolvedExecutable) "icons\$name.ico"
    if (Test-Path -LiteralPath $documentIcon) { [MaloShell.IconNotifications]::Changed($documentIcon) }
}
if ($ShortcutPath) {
    $resolvedShortcut = (Resolve-Path -LiteralPath $ShortcutPath).Path
    [MaloShell.IconNotifications]::Changed($resolvedShortcut)
}
Write-Output 'Refreshed Malo Shell icon notifications.'
