using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

// One local NTFS name, not a registry or an overwrite policy. A rename guard
// protects this opened name; other hard-link directory entries need own guards.
internal sealed class OutputFileIdentity : IDisposable
{
    internal readonly string FilePath, FinalPath, IdentityKey;
    internal readonly bool IsDirectory;
    private SafeFileHandle handle;

    private const uint GenericRead = 0x80000000u, ShareReadWrite = 3, ShareAll = 7;
    private const uint OpenExisting = 3, BackupSemantics = 0x02000000u;
    private const uint DirectoryAttribute = 0x10, DiskFile = 1, FixedDrive = 3;
    private const int FileAttributeTagInfo = 9, FileIdInfo = 18, MaximumOrdinaryPath = 259;
    private const string VolumePrefix = @"\\?\Volume{";

    [StructLayout(LayoutKind.Sequential)]
    private struct AttributeInformation { internal uint Attributes, ReparseTag; }
    [StructLayout(LayoutKind.Sequential)]
    private struct IdentityInformation { internal ulong VolumeSerial, Low, High; }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
    private static extern uint GetFileType(SafeFileHandle file);
    [DllImport("kernel32.dll", EntryPoint = "GetFileInformationByHandleEx", SetLastError = true, ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ReadAttributes(SafeFileHandle file, int kind, out AttributeInformation information, uint size);
    [DllImport("kernel32.dll", EntryPoint = "GetFileInformationByHandleEx", SetLastError = true, ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ReadIdentity(SafeFileHandle file, int kind, out IdentityInformation information, uint size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    private static extern uint GetFinalPathNameByHandleW(SafeFileHandle file, StringBuilder path, uint size, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern uint GetDriveTypeW(string root);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetVolumeInformationByHandleW(SafeFileHandle file, StringBuilder volumeName, uint volumeNameSize,
        out uint serial, out uint maximumComponent, out uint flags, StringBuilder fileSystem, uint fileSystemSize);

    private OutputFileIdentity(string path, string finalPath, string identity, bool directory, SafeFileHandle ownedHandle)
    {
        FilePath = path; FinalPath = finalPath; IdentityKey = identity; IsDirectory = directory; handle = ownedHandle;
    }

    // guardRename=true requires actual read access and excludes DELETE sharing.
    // guardRename=false requests metadata only and grants all sharing: no lock.
    internal static OutputFileIdentity Open(string path, bool directory, bool guardRename)
    {
        if (Environment.OSVersion.Platform != PlatformID.Win32NT)
            throw new PlatformNotSupportedException("output-identity-windows-required");
        string full = ValidatePath(path, directory);
        if (GetDriveTypeW(Path.GetPathRoot(full)) != FixedDrive)
            throw new NotSupportedException("output-identity-local-fixed-drive-required");

        SafeFileHandle opened = CreateFileW(full, guardRename ? GenericRead : 0u,
            guardRename ? ShareReadWrite : ShareAll, IntPtr.Zero, OpenExisting, BackupSemantics, IntPtr.Zero);
        try {
            if (opened == null || opened.IsInvalid) throw NativeFailure("output-identity-open");
            if (GetFileType(opened) != DiskFile) throw new NotSupportedException("output-identity-disk-object-required");
            AttributeInformation attributes;
            if (!ReadAttributes(opened, FileAttributeTagInfo, out attributes, (uint)Marshal.SizeOf(typeof(AttributeInformation))))
                throw NativeFailure("output-identity-type");
            bool actualDirectory = (attributes.Attributes & DirectoryAttribute) != 0;
            if (actualDirectory != directory) throw new IOException("output-identity-type-mismatch");

            string finalPath = ReadFinalPath(opened);
            string volumeRoot = VolumeRoot(finalPath);
            if (GetDriveTypeW(volumeRoot) != FixedDrive)
                throw new NotSupportedException("output-identity-local-fixed-volume-required");
            var fileSystem = new StringBuilder(64);
            var volumeName = new StringBuilder(256);
            uint volumeSerial, maximumComponent, volumeFlags;
            if (!GetVolumeInformationByHandleW(opened, volumeName, (uint)volumeName.Capacity,
                out volumeSerial, out maximumComponent, out volumeFlags, fileSystem, (uint)fileSystem.Capacity))
                throw NativeFailure("output-identity-volume");
            if (!String.Equals(fileSystem.ToString(), "NTFS", StringComparison.OrdinalIgnoreCase))
                throw new NotSupportedException("output-identity-ntfs-required");

            IdentityInformation identity;
            if (!ReadIdentity(opened, FileIdInfo, out identity, (uint)Marshal.SizeOf(typeof(IdentityInformation))))
                throw NativeFailure("output-identity-file-id-128");
            if (identity.Low == 0 && identity.High == 0) throw new IOException("output-identity-empty-file-id");
            // The GUID distinguishes separately mounted volumes, even if a
            // cloned serial happens to repeat. The serial and full 128-bit ID
            // come from this same live handle; no byte hash or path fallback.
            string key = volumeRoot.ToLowerInvariant() + "|" + identity.VolumeSerial.ToString("x16") + ":" +
                identity.Low.ToString("x16") + identity.High.ToString("x16");
            var result = new OutputFileIdentity(full, finalPath, key, actualDirectory, opened);
            opened = null;
            return result;
        } finally {
            if (opened != null) opened.Dispose();
        }
    }

    private static Win32Exception NativeFailure(string operation)
    {
        int error = Marshal.GetLastWin32Error();
        return new Win32Exception(error, operation);
    }

    private static string ReadFinalPath(SafeFileHandle file)
    {
        int capacity = 512;
        while (capacity <= 32768) {
            var path = new StringBuilder(capacity);
            // FILE_NAME_NORMALIZED (0) | VOLUME_NAME_GUID (1).
            uint length = GetFinalPathNameByHandleW(file, path, (uint)capacity, 1);
            if (length == 0) throw NativeFailure("output-identity-final-path");
            if (length < capacity) return path.ToString();
            if (length >= 32768) break;
            capacity = checked((int)length + 1);
        }
        throw new PathTooLongException("output-identity-final-path-too-long");
    }

    private static string VolumeRoot(string finalPath)
    {
        Guid guid;
        int close = VolumePrefix.Length + 36;
        if (!finalPath.StartsWith(VolumePrefix, StringComparison.OrdinalIgnoreCase) || finalPath.Length <= close + 1 ||
            finalPath[close] != '}' || finalPath[close + 1] != '\\' ||
            !Guid.TryParseExact(finalPath.Substring(VolumePrefix.Length, 36), "D", out guid))
            throw new NotSupportedException("output-identity-volume-guid-required");
        return finalPath.Substring(0, close + 2);
    }

    // Syntactic validation for an as-yet nonexistent file destination. This
    // neither authorizes access nor proves its parent is on a supported volume.
    internal static string ValidatePath(string path) { return ValidatePath(path, false); }

    private static string ValidatePath(string path, bool directory)
    {
        if (String.IsNullOrEmpty(path) || path.Length > MaximumOrdinaryPath || path.Length < 3 ||
            !((path[0] >= 'a' && path[0] <= 'z') || (path[0] >= 'A' && path[0] <= 'Z')) ||
            path[1] != ':' || (path[2] != '\\' && path[2] != '/'))
            throw new ArgumentException("output-identity-local-absolute-path-required", "path");
        for (int index = 0; index < path.Length; index++) {
            char value = path[index];
            if (value < 32 || value == '"' || value == '<' || value == '>' || value == '|' || value == '*' || value == '?' || (value == ':' && index != 1))
                throw new ArgumentException("output-identity-invalid-path-character", "path");
        }
        string normalized = path.Replace('/', '\\');
        if (normalized.Length > 3 && normalized.EndsWith("\\", StringComparison.Ordinal)) {
            if (!directory) throw new ArgumentException("output-identity-file-trailing-separator", "path");
            normalized = normalized.Substring(0, normalized.Length - 1);
        }
        string[] components = normalized.Substring(3).Split('\\');
        if (normalized.Length > 3) foreach (string component in components) {
            if (component.Length == 0 || component == "." || component == ".." || component.EndsWith(".", StringComparison.Ordinal) ||
                component.EndsWith(" ", StringComparison.Ordinal) || DeviceName(component))
                throw new ArgumentException("output-identity-invalid-path-component", "path");
        }
        string full = Path.GetFullPath(normalized);
        if (full.Length > MaximumOrdinaryPath) throw new PathTooLongException("output-identity-path-too-long");
        return full;
    }

    private static bool DeviceName(string component)
    {
        string name = component.Split('.')[0].TrimEnd(' ').ToUpperInvariant();
        if (name == "CON" || name == "PRN" || name == "AUX" || name == "NUL" || name == "CLOCK$" || name == "CONIN$" || name == "CONOUT$") return true;
        if (name.Length != 4 || !(name.StartsWith("COM", StringComparison.Ordinal) || name.StartsWith("LPT", StringComparison.Ordinal))) return false;
        return name[3] >= '1' && name[3] <= '9' || name[3] == '\u00b9' || name[3] == '\u00b2' || name[3] == '\u00b3';
    }

    public void Dispose()
    {
        SafeFileHandle owned = Interlocked.Exchange(ref handle, null);
        if (owned != null) owned.Dispose();
    }
}
