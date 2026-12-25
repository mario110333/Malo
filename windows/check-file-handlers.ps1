param(
    [Parameter(Mandatory = $true)][string]$ExecutablePath,
    [switch]$RequireDedicatedDefaults
)
$ErrorActionPreference = 'Stop'
$exePath = (Resolve-Path -LiteralPath $ExecutablePath).Path
if (-not ('MaloAssociations.Probe' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
namespace MaloAssociations {
    [ComImport, Guid("71e806fb-8dee-46fc-bf8c-7748a8a1ae13"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IObjectWithProgID {
        [PreserveSig] int SetProgID([MarshalAs(UnmanagedType.LPWStr)] string progId);
        [PreserveSig] int GetProgID([MarshalAs(UnmanagedType.LPWStr)] out string progId);
    }
    [ComImport, Guid("973810ae-9599-4b88-9e4d-6ee98c9552da"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IEnumAssocHandlers {
        [PreserveSig] int Next(uint count, [MarshalAs(UnmanagedType.Interface)] out IAssocHandler handler, out uint fetched);
    }
    [ComImport, Guid("f04061ac-1659-4a3f-a954-775aa57fc083"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAssocHandler {
        [PreserveSig] int GetName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        [PreserveSig] int GetUIName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        [PreserveSig] int GetIconLocation([MarshalAs(UnmanagedType.LPWStr)] out string path, out int index);
    }
    public class Handler {
        public string Extension, Executable, DisplayName, Icon, ProgID;
        public int IconIndex;
    }
    public static class Probe {
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        static extern int SHAssocEnumHandlers(string extension, uint filter, out IEnumAssocHandlers handlers);
        [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        static extern int AssocQueryStringW(uint flags, uint query, string association, string extra, StringBuilder output, ref uint length);
        public static string Query(string extension, uint query) {
            uint length = 0;
            AssocQueryStringW(0, query, extension, null, null, ref length);
            if (length == 0 || length > 32768) return null;
            var output = new StringBuilder((int)length);
            return AssocQueryStringW(0, query, extension, null, output, ref length) == 0 ? output.ToString() : null;
        }
        public static Handler[] Find(string extension, string executable) {
            IEnumAssocHandlers handlers;
            Marshal.ThrowExceptionForHR(SHAssocEnumHandlers(extension, 0, out handlers));
            var matches = new List<Handler>();
            try {
                IAssocHandler handler; uint fetched;
                while (handlers.Next(1, out handler, out fetched) == 0 && fetched == 1) {
                    try {
                        string name;
                        if (handler.GetName(out name) < 0 || !String.Equals(name, executable, StringComparison.OrdinalIgnoreCase)) continue;
                        string displayName, icon; int index;
                        Marshal.ThrowExceptionForHR(handler.GetUIName(out displayName));
                        Marshal.ThrowExceptionForHR(handler.GetIconLocation(out icon, out index));
                        string progId;
                        Marshal.ThrowExceptionForHR(((IObjectWithProgID)handler).GetProgID(out progId));
                        matches.Add(new Handler { Extension = extension, Executable = name, DisplayName = displayName, Icon = icon, IconIndex = index, ProgID = progId });
                    } finally { Marshal.ReleaseComObject(handler); }
                }
            } finally { Marshal.ReleaseComObject(handlers); }
            return matches.ToArray();
        }
    }
}
'@
}
# Candidate and effective-default checks are separate. Neither proves the modern
# Settings list or actual Explorer rendering; those still need real UI evidence.
foreach ($extension in @('.md', '.markdown', '.txt')) {
    $matches = @([MaloAssociations.Probe]::Find($extension, $exePath))
    $expectedName = if ($extension -eq '.txt') { 'Malo Preview (Text)' } else { 'Malo Preview (Markdown)' }
    $expectedProgId = if ($extension -eq '.txt') { 'MaloPreview.Text' } else { 'MaloPreview.Markdown' }
    if (-not ($matches | Where-Object { $_.DisplayName -eq $expectedName -and $_.ProgID -eq $expectedProgId })) { throw "Windows did not return the canonical Malo handler for $extension" }
    $current = [MaloAssociations.Probe]::Query($extension, 20)
    if ($RequireDedicatedDefaults -and $current -ne $expectedProgId) { throw "Dedicated default is not effective for ${extension}: $current" }
    [pscustomobject]@{ Extension = $extension; CandidateVerified = $true; CandidateProgID = $expectedProgId; EffectiveProgID = $current; DedicatedDefault = ($current -eq $expectedProgId); EffectiveCommand = [MaloAssociations.Probe]::Query($extension, 1); EffectiveDocumentIcon = [MaloAssociations.Probe]::Query($extension, 15); ModernSettingsVerified = $false; ExplorerVisualVerified = $false }
}
