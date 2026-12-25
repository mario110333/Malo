using System;
using System.IO;
using System.Text;
using System.Security.Cryptography;
using System.Threading;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

internal sealed class DocumentFileError : IOException
{
    internal readonly string Code;
    internal readonly string RecoveryPath;
    internal readonly string OutputPath, OutputOutcome;
    internal DocumentFileError(string code, string message, string recoveryPath = null, string outputPath = null, string outputOutcome = null) : base(message)
    { Code = code; RecoveryPath = recoveryPath; OutputPath = outputPath; OutputOutcome = outputOutcome; }
}

// Output-only target snapshot. The expected branch never changes after the
// system picker: an absent destination may only Move, an existing one Replace.
internal sealed class ExportTargetVersion
{
    internal readonly string FilePath, ByteVersion;
    internal ExportTargetVersion(string path, string version) { FilePath = path; ByteVersion = version; }
}
internal static class DocumentExports
{
    internal static ExportTargetVersion CaptureTargetVersion(string path)
    {
        string full = Path.GetFullPath(path);
        try {
            if ((File.GetAttributes(full) & FileAttributes.Directory) != 0)
                throw new DocumentFileError("invalid-target", "The output target is a directory.");
            return new ExportTargetVersion(full, DocumentFiles.FileVersion(full));
        } catch (FileNotFoundException) { return new ExportTargetVersion(full, null); }
          catch (DirectoryNotFoundException) { return new ExportTargetVersion(full, null); }
    }
    internal static string CommitPreparedFile(string temporary, ExportTargetVersion expected, Action validateProtection, Func<string, string> readBackupVersion = null)
    {
        string prepared = Path.GetFullPath(temporary), destination = expected.FilePath;
        if (String.Equals(prepared, destination, StringComparison.OrdinalIgnoreCase) ||
            !String.Equals(Path.GetDirectoryName(prepared), Path.GetDirectoryName(destination), StringComparison.OrdinalIgnoreCase))
            throw new DocumentFileError("invalid-target", "Prepared output must be a distinct file in the destination directory.");
        var current = CaptureTargetVersion(destination);
        if (current.ByteVersion != expected.ByteVersion)
            throw new DocumentFileError("export-conflict", "The selected output target changed. Prepared output was retained.", prepared, destination, "not-committed");
        // Keep the live source/open-target check adjacent to the actual commit.
        // Tests can use this boundary to simulate a competing process after the
        // version check, while still executing the real Windows Move/Replace.
        if (validateProtection != null) validateProtection();
        if (expected.ByteVersion == null) {
            try { File.Move(prepared, destination); }
            catch (IOException) {
                if (File.Exists(prepared) && File.Exists(destination))
                    throw new DocumentFileError("export-conflict", "Another process created the selected output target. Prepared output was retained.", prepared, destination, "not-committed");
                throw new DocumentFileError("export-commit-unknown", "The output commit could not be confirmed. Inspect the target before retrying.", File.Exists(prepared) ? prepared : null, destination, "unknown");
            }
            return null;
        }
        string backup = destination + "." + Guid.NewGuid().ToString("N") + ".moonreader-export-backup";
        try { File.Replace(prepared, destination, backup); }
        catch (IOException) { throw new DocumentFileError("export-commit-unknown", "The replacement result could not be confirmed. Inspect the target before retrying.", File.Exists(prepared) ? prepared : File.Exists(backup) ? backup : null, destination, "unknown"); }
        string replaced;
        try { replaced = readBackupVersion == null ? DocumentFiles.FileVersion(backup) : readBackupVersion(backup); }
        catch (Exception error) { throw new DocumentFileError("export-committed-unverified", "The target was replaced, but its recovery copy could not be verified: " + error.Message, backup, destination, "committed-unverified"); }
        if (replaced != expected.ByteVersion)
            throw new DocumentFileError("export-conflict-recovery", "The target was replaced during the final race window. The competing version is retained in the recovery copy.", backup, destination, "committed-with-recovery");
        return backup;
    }
}

internal sealed class DocumentFile
{
    public string name { get; set; }
    public string filePath { get; set; }
    public string assetRoot { get; set; }
    public string content { get; set; }
    public string fileVersion { get; set; }
    public string encoding { get; set; }
    public string lineEnding { get; set; }
    public string fileKind { get; set; }
    public string recoveryPath { get; set; }
}

internal sealed class DocumentAsset
{
    public string relativePath { get; set; }
    public string filePath { get; set; }
}

internal static class DocumentAssets
{
    internal const int MaxBytes = 20 * 1024 * 1024;
    private static readonly Dictionary<string, KeyValuePair<long,string>> Seen = new Dictionary<string, KeyValuePair<long,string>>(StringComparer.OrdinalIgnoreCase);
    private static readonly Dictionary<string, KeyValuePair<long,string>> Served = new Dictionary<string, KeyValuePair<long,string>>(StringComparer.OrdinalIgnoreCase);
    internal static void RememberImage(string path, byte[] bytes)
    {
        if (bytes.Length > MaxBytes) return;
        string digest = DocumentFiles.Version(bytes);
        lock (Seen) {
            if (Served.Count >= 256 && !Served.ContainsKey(path)) Served.Clear();
            Served[path] = new KeyValuePair<long,string>(bytes.Length, digest);
        }
    }
    internal static void ConfirmImage(string document,string reference) {
        if (String.IsNullOrEmpty(reference) || Path.IsPathRooted(reference) || reference.IndexOf(':')>=0) return;
        string root=Path.GetDirectoryName(DocumentFiles.FullPath(document)), path=Path.GetFullPath(Path.Combine(root,reference.Replace('/',Path.DirectorySeparatorChar)));
        if(!path.StartsWith(root.TrimEnd(Path.DirectorySeparatorChar)+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)) return;
        lock(Seen){
            KeyValuePair<long,string> shown;
            if(!Served.TryGetValue(path,out shown))return;
            if(Seen.Count>=256&&!Seen.ContainsKey(path))Seen.Clear();
            Seen[path]=shown;Served.Remove(path);
        }
    }
    // Search only the document folder and its owned asset folders. Equal filenames alone
    // are insufficient. Never rewrite, rename or delete any file during this lookup.
    internal static DocumentAsset Locate(string document, string reference)
    {
        string root = Path.GetDirectoryName(DocumentFiles.FullPath(document));
        if (String.IsNullOrEmpty(reference) || reference.IndexOf(':') >= 0 || Path.IsPathRooted(reference)) return null;
        string lost = Path.GetFullPath(Path.Combine(root, reference.Replace('/', Path.DirectorySeparatorChar)));
        string prefix = root.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        if (!lost.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return null;
        KeyValuePair<long,string> known;
        lock (Seen) Seen.TryGetValue(lost, out known);
        string name = Path.GetFileNameWithoutExtension(lost).ToLowerInvariant();
        bool addressed = System.Text.RegularExpressions.Regex.IsMatch(name, "^[a-f0-9]{64}$");
        string digest = addressed ? name : known.Value;
        if (digest == null) return null;
        if (addressed && known.Value != digest) known = new KeyValuePair<long,string>();
        if (!System.Text.RegularExpressions.Regex.IsMatch(digest, "^[a-f0-9]{64}$")) return null;
        var folders = new List<string> { root };
        string oldFolder = Path.GetDirectoryName(lost);
        if (oldFolder != root && Directory.Exists(oldFolder)) folders.Add(oldFolder);
        foreach (string common in new [] { "assets", "images", "figures", "img", "media", "图片" }) {
            string directory=Path.Combine(root,common);
            if (Directory.Exists(directory) && !folders.Contains(directory)) folders.Add(directory);
        }
        foreach (string directory in Directory.EnumerateDirectories(root, "*.assets")) {
            if (folders.Count >= 24) break;
            if (!folders.Contains(directory)) folders.Add(directory);
        }
        int checkedEntries = 0;
        long remaining = 64L * 1024 * 1024;
        foreach (string folder in folders) {
            try { RejectLinkedResource(folder); } catch (IOException) { continue; }
            foreach (string path in Directory.EnumerateFiles(folder)) {
                if (++checkedEntries > 1024) return null;
                if (String.Equals(path,lost,StringComparison.OrdinalIgnoreCase) ||
                    !System.Text.RegularExpressions.Regex.IsMatch(Path.GetExtension(path), "^\\.(png|jpe?g|gif|bmp|webp)$",System.Text.RegularExpressions.RegexOptions.IgnoreCase)) continue;
                try {
                    RejectLinkedResource(path);
                    long size = new FileInfo(path).Length;
                    if (size > MaxBytes || size > remaining || (known.Value != null && size != known.Key)) continue;
                    remaining -= size;
                    if (DocumentFiles.FileVersion(path) == digest)
                        return new DocumentAsset { filePath=path, relativePath=path.Substring(prefix.Length).Replace('\\','/') };
                } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
        }
        return null;
    }
    internal static DocumentFile SaveAs(string associatedPath, string readOnlyAssetSource, string target, string[] imagePaths,
        bool allowRootChange, Predicate<string> isOpened, string content, string encoding, string expectedVersion,
        Action outputMayHaveCommitted = null, string loadedSourceVersion = null)
    {
        using (var copies = new SaveAsCopies()) {
            PrepareSaveAs(associatedPath, readOnlyAssetSource, target, imagePaths, allowRootChange, isOpened, copies, loadedSourceVersion, expectedVersion != null);
            return DocumentFiles.Save(target, content, encoding, expectedVersion, () => {
                copies.Keep = true;
                if (outputMayHaveCommitted != null) outputMayHaveCommitted();
            });
        }
    }

    private static void PrepareSaveAs(string associatedPath, string readOnlyAssetSource, string target, string[] imagePaths,
        bool allowRootChange, Predicate<string> isOpened, SaveAsCopies copies, string loadedSourceVersion, bool replacingTarget)
    {
        bool detached = !String.IsNullOrEmpty(readOnlyAssetSource);
        if (detached && !String.IsNullOrEmpty(associatedPath))
            throw new DocumentFileError("invalid-request", "A detached copy cannot have a writable source.");
        string source = detached ? readOnlyAssetSource : associatedPath;
        if (!String.IsNullOrEmpty(source)) source = DocumentFiles.FullPath(source);
        target = DocumentFiles.FullPath(target);
        if (detached && String.Equals(source, target, StringComparison.OrdinalIgnoreCase))
            throw new DocumentFileError("target-open", "Choose a different file for the recovered copy.");
        if (detached) RejectLinkedResource(target);
        if (!allowRootChange && (String.IsNullOrEmpty(source) ||
            !String.Equals(Path.GetDirectoryName(source), Path.GetDirectoryName(target), StringComparison.OrdinalIgnoreCase)))
            throw new DocumentFileError("association-resources-unverified", "Local resource history cannot yet move across folders.");
        if (String.IsNullOrEmpty(source) || imagePaths == null || imagePaths.Length == 0) return;
        if (!isOpened(source)) throw new DocumentFileError("not-opened", "Open the source file before copying its images.");
        if (!detached) {
            if (String.Equals(Path.GetDirectoryName(source), Path.GetDirectoryName(target), StringComparison.OrdinalIgnoreCase)) return;
            // Never use the version sampled at the picker destination as proof
            // of the source. Keep the loaded original stable through commit.
            RejectLinkedResource(source);
            RejectLinkedResource(target);
            if (replacingTarget || File.Exists(target) || Directory.Exists(target))
                throw new DocumentFileError("asset-target-exists", "Choose a new filename for the document and its images.");
            if (String.IsNullOrEmpty(loadedSourceVersion) || !File.Exists(source))
                throw new DocumentFileError("asset-source-unavailable", "The original document cannot be verified.");
            string actual;
            try { copies.Pin(source); actual = DocumentFiles.FileVersion(source); }
            catch (IOException) { throw new DocumentFileError("asset-source-unavailable", "The original document could not be read."); }
            catch (UnauthorizedAccessException) { throw new DocumentFileError("asset-source-unavailable", "Access to the original document was denied."); }
            if (actual != loadedSourceVersion)
                throw new DocumentFileError("asset-source-changed", "The original document changed after opening.");
        }
        CopyForSaveAs(source, target, imagePaths, copies);
    }
    private static void CopyForSaveAs(string source, string target, string[] imagePaths, SaveAsCopies copies)
    {
        string sourceRoot = Path.GetDirectoryName(DocumentFiles.FullPath(source));
        string targetRoot = Path.GetDirectoryName(DocumentFiles.FullPath(target));
        bool sameRoot = String.Equals(sourceRoot, targetRoot, StringComparison.OrdinalIgnoreCase);
        if (imagePaths.Length > 10000) throw new DocumentFileError("asset-limit", "Too many image references.");
        // Only subfolders of a still-present selected directory may be made.
        // Directory.CreateDirectory below would otherwise recreate a vanished root.
        if (!sameRoot) copies.PinDirectory(targetRoot);
        foreach (string image in imagePaths) {
            if (String.IsNullOrEmpty(image)) throw new DocumentFileError("asset-path", "The image path is empty.");
            string relative = Uri.UnescapeDataString(image).Replace('/', Path.DirectorySeparatorChar);
            if (Path.IsPathRooted(relative) || relative.IndexOf(':') >= 0 || relative.StartsWith("#")) {
                throw new DocumentFileError("asset-path", "Only relative image paths can be copied.");
            }
            string destination = Path.GetFullPath(Path.Combine(targetRoot, relative));
            if (!destination.StartsWith(targetRoot.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                throw new DocumentFileError("asset-path", "Images above the document directory must be imported first.");
            string original = Path.GetFullPath(Path.Combine(sourceRoot, relative));
            if (!original.StartsWith(sourceRoot.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                throw new DocumentFileError("asset-path", "The image must be inside the source document directory.");
            if (copies.Contains(destination)) continue;
            string extension = Path.GetExtension(original).ToLowerInvariant();
            if (extension != ".png" && extension != ".jpg" && extension != ".jpeg" && extension != ".gif" && extension != ".webp" && extension != ".bmp" && extension != ".svg")
                throw new DocumentFileError("asset-format", "Unsupported local image extension.");
            // A nested destination may have just created this path for another
            // reference. It cannot stand in for a missing source image.
            if (copies.Contains(original) || !File.Exists(original))
                throw new DocumentFileError("asset-missing", "A local image is missing.");
            RejectLinkedResource(original);
            RejectLinkedResource(destination);
            string digest;
            byte[] bytes = ReadSaveAsImage(original, extension, out digest);
            if (sameRoot) continue;
            string parent = Path.GetDirectoryName(destination);
            for (string check = parent; !String.Equals(check, targetRoot, StringComparison.OrdinalIgnoreCase); check = Path.GetDirectoryName(check))
                if (Directory.Exists(check) && (File.GetAttributes(check) & FileAttributes.ReparsePoint) != 0)
                    throw new DocumentFileError("asset-path", "Resource directories cannot be links.");
            Directory.CreateDirectory(parent);
            if (File.Exists(destination)) {
                copies.Pin(destination);
                if (DocumentFiles.Version(ReadImage(destination)) != digest)
                    throw new DocumentFileError("asset-conflict", "An image at the destination has different content.");
                continue;
            }
            WriteNewImage(destination, bytes, copies);
        }
    }
    // A recovered copy lacks a writable document association, but its images
    // must pass the same content and format checks as an ordinary Save As.
    private static byte[] ReadSaveAsImage(string original, string extension, out string digest)
    {
        byte[] bytes;
        try { bytes = ReadImage(original); }
        catch (DocumentFileError) { throw; }
        catch (IOException) { throw new DocumentFileError("asset-source-unavailable", "A source image could not be read."); }
        catch (UnauthorizedAccessException) { throw new DocumentFileError("asset-source-unavailable", "Access to the source image was denied."); }
        digest = DocumentFiles.Version(bytes);
        string name = Path.GetFileNameWithoutExtension(original).ToLowerInvariant();
        KeyValuePair<long,string> known;
        lock (Seen) Seen.TryGetValue(original, out known);
        if ((known.Value != null && known.Value != digest) ||
            (System.Text.RegularExpressions.Regex.IsMatch(name, "^[a-f0-9]{64}$") && name != digest))
            throw new DocumentFileError("asset-source-changed", "The image differs from its displayed or content-addressed bytes.");
        if (extension != ".svg") {
            string signature;
            try { signature = ImageExtension(bytes); }
            catch (DocumentFileError) { throw new DocumentFileError("asset-format", "Unrecognized image signature."); }
            if (signature != (extension == ".jpeg" ? ".jpg" : extension))
                throw new DocumentFileError("asset-format", "The image signature does not match its extension.");
        }
        return bytes;
    }
    internal static void RejectLinkedResource(string file)
    {
        for (string item = file; item != null; item = Path.GetDirectoryName(item)) {
            if ((File.Exists(item) || Directory.Exists(item)) && (File.GetAttributes(item) & FileAttributes.ReparsePoint) != 0)
                throw new DocumentFileError("asset-path", "A recovered image cannot be copied through a linked path.");
        }
    }
    internal static byte[] ReadImage(string path)
    {
        using (FileStream stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            if (stream.Length > MaxBytes) throw new DocumentFileError("image-too-large", "Images must be at most 20 MB.");
            byte[] bytes = new byte[(int)stream.Length];
            int count = 0, read;
            while (count < bytes.Length && (read = stream.Read(bytes, count, bytes.Length - count)) > 0) count += read;
            if (count != bytes.Length) throw new IOException("Incomplete image read.");
            return bytes;
        }
    }
    internal static DocumentAsset Import(string documentPath, byte[] bytes)
    {
        string document = DocumentFiles.FullPath(documentPath);
        if (!File.Exists(document)) throw new DocumentFileError("not-found", "Save the document before inserting an image.");
        if (bytes == null || bytes.Length > MaxBytes) throw new DocumentFileError("image-too-large", "Images must be at most 20 MB.");
        string extension = ImageExtension(bytes);
        string parent = Path.GetDirectoryName(document);
        string folderName = Path.GetFileNameWithoutExtension(document) + ".assets";
        string folder = Path.GetFullPath(Path.Combine(parent, folderName));
        if (!folder.StartsWith(parent.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new DocumentFileError("invalid-path", "Invalid resource directory.");
        Directory.CreateDirectory(folder);
        if ((File.GetAttributes(folder) & FileAttributes.ReparsePoint) != 0)
            throw new DocumentFileError("invalid-path", "Resource directory cannot be a link.");
        string digest = DocumentFiles.Version(bytes);
        string name = digest + extension;
        string destination = Path.Combine(folder, name);
        RejectLinkedResource(destination);
        if (!File.Exists(destination)) {
            // Earlier releases wrote randomly named assets. Keep an existing
            // verified reference when possible, including its original filename.
            int scanned=0; long budget=64L*1024*1024;
            foreach (string previous in Directory.EnumerateFiles(folder, "*"+extension)) {
                if (++scanned>256 || budget<bytes.Length) break;
                Guid generated;
                if (!Guid.TryParseExact(Path.GetFileNameWithoutExtension(previous),"N",out generated)) continue;
                try {
                    RejectLinkedResource(previous);
                    if (new FileInfo(previous).Length != bytes.Length) continue;
                    budget-=bytes.Length;
                    if (DocumentFiles.FileVersion(previous)==digest)
                        return new DocumentAsset { relativePath=folderName+"/"+Path.GetFileName(previous),filePath=previous };
                } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
            try { WriteNewImage(destination, bytes); } catch (IOException) { if (!File.Exists(destination)) throw; }
        }
        if (new FileInfo(destination).Length != bytes.Length || DocumentFiles.FileVersion(destination) != digest)
            throw new DocumentFileError("asset-conflict", "The existing image differs and has been preserved.");
        return new DocumentAsset { relativePath = folderName + "/" + name, filePath = destination };
    }
    private static void WriteNewImage(string destination, byte[] bytes, SaveAsCopies copies = null)
    {
        string temporary = Path.Combine(Path.GetDirectoryName(destination), ".moonreader-image-" + Guid.NewGuid().ToString("N") + ".tmp");
        try {
            using (FileStream stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                stream.Write(bytes, 0, bytes.Length); stream.Flush(true);
            }
            if (copies == null) File.Move(temporary, destination);
            else copies.Publish(temporary, destination);
        } finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    // Keep a handle with DELETE access through the Markdown commit. It lets
    // rollback remove only the file this save created and prevents replacement
    // or writes to that file until the transaction has a known outcome.
    private sealed class SaveAsCopies : IDisposable
    {
        private readonly Dictionary<string, SafeFileHandle> files = new Dictionary<string, SafeFileHandle>(StringComparer.OrdinalIgnoreCase);
        private readonly List<FileStream> pinned = new List<FileStream>();
        private SafeFileHandle selectedDirectory;
        internal bool Keep;
        internal bool Contains(string path) { return files.ContainsKey(path); }
        internal void Pin(string path) { pinned.Add(File.OpenRead(path)); }
        internal void PinDirectory(string path)
        {
            const uint ReadAttributes = 0x80, ShareWrite = 2, BackupSemantics = 0x02000000;
            selectedDirectory = CreateFileW(path, ReadAttributes, ShareRead | ShareWrite, IntPtr.Zero, OpenExisting, BackupSemantics, IntPtr.Zero);
            if (selectedDirectory.IsInvalid)
                throw new DocumentFileError("save-folder-unavailable", "The selected directory is no longer accessible.");
        }

        private const uint DeleteAccess = 0x00010000, ShareRead = 1, OpenExisting = 3;
        private const int FileRenameInfo = 3, FileDispositionInfo = 4;
        [StructLayout(LayoutKind.Sequential)]
        private struct RenameInformation { internal int ReplaceIfExists; internal IntPtr RootDirectory; internal uint FileNameLength; internal ushort FileName; }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        private static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetFileInformationByHandle(SafeFileHandle file, int kind, IntPtr data, uint size);

        internal void Publish(string temporary, string destination)
        {
            byte[] name = Encoding.Unicode.GetBytes(destination);
            // FILE_RENAME_INFO is a fixed header followed by the UTF-16 name.
            int offset = Marshal.OffsetOf(typeof(RenameInformation), "FileName").ToInt32();
            int size = Math.Max(Marshal.SizeOf(typeof(RenameInformation)), offset + name.Length + sizeof(char));
            IntPtr data = Marshal.AllocHGlobal(size);
            SafeFileHandle handle = null;
            try {
                Marshal.StructureToPtr(new RenameInformation { FileNameLength = (uint)name.Length }, data, false);
                Marshal.Copy(name, 0, IntPtr.Add(data, offset), name.Length);
                Marshal.WriteInt16(data, offset + name.Length, 0);
                handle = CreateFileW(temporary, DeleteAccess, ShareRead, IntPtr.Zero, OpenExisting, 0, IntPtr.Zero);
                if (handle.IsInvalid) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                if (!SetFileInformationByHandle(handle, FileRenameInfo, data, (uint)size))
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                files.Add(destination, handle);
                handle = null;
            } finally {
                if (handle != null) handle.Dispose();
                Marshal.FreeHGlobal(data);
            }
        }

        public void Dispose()
        {
            bool incomplete = false;
            IntPtr disposition = Keep || files.Count == 0 ? IntPtr.Zero : Marshal.AllocHGlobal(1);
            try {
                if (disposition != IntPtr.Zero) Marshal.WriteByte(disposition, 1);
                foreach (SafeFileHandle handle in files.Values) {
                    if (disposition != IntPtr.Zero && !SetFileInformationByHandle(handle, FileDispositionInfo, disposition, 1))
                        incomplete = true;
                    handle.Dispose();
                }
            } finally {
                if (disposition != IntPtr.Zero) Marshal.FreeHGlobal(disposition);
                if (selectedDirectory != null) selectedDirectory.Dispose();
                foreach (var stream in pinned) stream.Dispose();
            }
            if (incomplete) throw new DocumentFileError("asset-rollback-failed", "Markdown was not saved, but some copied images could not be removed.");
        }
    }
    private static string ImageExtension(byte[] bytes)
    {
        if (bytes.Length >= 24 && bytes[0] == 137 && Encoding.ASCII.GetString(bytes, 1, 3) == "PNG" && bytes[4] == 13 && bytes[5] == 10 && bytes[6] == 26 && bytes[7] == 10) return ".png";
        if (bytes.Length >= 4 && bytes[0] == 255 && bytes[1] == 216 && bytes[2] == 255) return ".jpg";
        if (bytes.Length >= 10 && (Encoding.ASCII.GetString(bytes, 0, 6) == "GIF87a" || Encoding.ASCII.GetString(bytes, 0, 6) == "GIF89a")) return ".gif";
        if (bytes.Length >= 26 && bytes[0] == 66 && bytes[1] == 77) return ".bmp";
        if (bytes.Length >= 16 && Encoding.ASCII.GetString(bytes, 0, 4) == "RIFF" && Encoding.ASCII.GetString(bytes, 8, 4) == "WEBP") return ".webp";
        throw new DocumentFileError("invalid-image", "Use a PNG, JPEG, GIF, BMP or WebP image.");
    }
}

internal static class DocumentFiles
{
    internal static string FullPath(string path)
    {
        string full = Path.GetFullPath(path);
        string extension = Path.GetExtension(full).ToLowerInvariant();
        if (extension != ".md" && extension != ".markdown" && extension != ".txt")
            throw new DocumentFileError("unsupported-format", "Only Markdown and text files are supported.");
        return full;
    }

    internal static string Version(byte[] bytes)
    {
        using (SHA256 hash = SHA256.Create())
            return BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
    }

    // Monitoring must hash the same bytes as save conflict detection, without
    // allocating a full-document byte array on every background poll.
    internal static string FileVersion(string path, CancellationToken cancellation = default(CancellationToken))
    {
        cancellation.ThrowIfCancellationRequested();
        using (FileStream stream = File.OpenRead(path))
        using (SHA256 hash = SHA256.Create()) {
            byte[] buffer = new byte[64 * 1024];
            int read;
            while (true) {
                cancellation.ThrowIfCancellationRequested();
                read = stream.Read(buffer, 0, buffer.Length);
                if (read == 0) break;
                hash.TransformBlock(buffer, 0, read, buffer, 0);
            }
            cancellation.ThrowIfCancellationRequested();
            hash.TransformFinalBlock(buffer, 0, 0);
            return BitConverter.ToString(hash.Hash).Replace("-", "").ToLowerInvariant();
        }
    }

    private static Encoding Codec(string name)
    {
        switch (name)
        {
            case "utf-8": return new UTF8Encoding(false, true);
            case "utf-8-bom": return new UTF8Encoding(true, true);
            case "utf-16le": return new UnicodeEncoding(false, true, true);
            case "utf-16be": return new UnicodeEncoding(true, true, true);
            case "utf-16le-no-bom": return new UnicodeEncoding(false, false, true);
            case "utf-16be-no-bom": return new UnicodeEncoding(true, false, true);
            case "gb18030": return Encoding.GetEncoding(54936, EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback);
            default: throw new DocumentFileError("unsupported-encoding", "Unsupported text encoding.");
        }
    }

    private static string LineEnding(string content)
    {
        bool crlf = content.Contains("\r\n");
        string other = content.Replace("\r\n", "");
        bool lf = other.Contains("\n"), cr = other.Contains("\r");
        int kinds = (crlf ? 1 : 0) + (lf ? 1 : 0) + (cr ? 1 : 0);
        return kinds > 1 ? "mixed" : crlf ? "crlf" : lf ? "lf" : cr ? "cr" : "none";
    }

    internal static DocumentFile Read(string path, string selectedEncoding = null, CancellationToken cancellation = default(CancellationToken))
    {
        string full = FullPath(path);
        cancellation.ThrowIfCancellationRequested();
        if (!cancellation.CanBeCanceled) return Decode(full, File.ReadAllBytes(full), selectedEncoding);
        byte[] bytes;
        using (FileStream stream = File.OpenRead(full)) {
            cancellation.ThrowIfCancellationRequested();
            if (stream.Length > Int32.MaxValue) throw new IOException("Document is too large to read.");
            bytes = new byte[(int)stream.Length];
            int offset = 0;
            while (offset < bytes.Length) {
                cancellation.ThrowIfCancellationRequested();
                int read = stream.Read(bytes, offset, Math.Min(64 * 1024, bytes.Length - offset));
                if (read == 0) throw new IOException("Document changed while reading.");
                offset += read;
            }
            cancellation.ThrowIfCancellationRequested();
        }
        DocumentFile document = Decode(full, bytes, selectedEncoding);
        cancellation.ThrowIfCancellationRequested();
        return document;
    }

    internal static void ExportRecovery(string source, string destination)
    {
        string backup = Path.GetFullPath(source);
        if (!backup.EndsWith(".moonreader-backup", StringComparison.OrdinalIgnoreCase))
            throw new DocumentFileError("unsupported-format", "Choose a Malo recovery file.");
        string target = FullPath(destination);
        if (File.Exists(target)) throw new DocumentFileError("conflict", "Choose a new file name for the recovered copy.");
        string temporary = Path.Combine(Path.GetDirectoryName(target), ".moonreader-recovery-" + Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            using (FileStream input = new FileStream(backup, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (FileStream output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            { input.CopyTo(output); output.Flush(true); }
            File.Move(temporary, target);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    internal static DocumentFile Decode(string full, byte[] bytes, string selectedEncoding)
    {
        string encoding = selectedEncoding ?? "utf-8";
        int skip = 0;
        if (bytes.Length >= 4 && ((bytes[0] == 255 && bytes[1] == 254 && bytes[2] == 0 && bytes[3] == 0) ||
            (bytes[0] == 0 && bytes[1] == 0 && bytes[2] == 254 && bytes[3] == 255)))
            throw new DocumentFileError("unsupported-encoding", "UTF-32 is not supported yet.");
        if (bytes.Length >= 3 && bytes[0] == 239 && bytes[1] == 187 && bytes[2] == 191) { encoding = "utf-8-bom"; skip = 3; }
        else if (bytes.Length >= 2 && bytes[0] == 255 && bytes[1] == 254) { encoding = "utf-16le"; skip = 2; }
        else if (bytes.Length >= 2 && bytes[0] == 254 && bytes[1] == 255) { encoding = "utf-16be"; skip = 2; }
        string content;
        try { content = Codec(encoding).GetString(bytes, skip, bytes.Length - skip); }
        catch (DecoderFallbackException) { throw new DocumentFileError("encoding-required", "Choose the source encoding before reading or saving this file."); }
        // BOM-less UTF-16/binary data can be valid UTF-8 but is not plain UTF-8 text.
        if (content.IndexOf('\0') >= 0)
            throw new DocumentFileError("encoding-required", "The file contains NUL characters; choose its encoding or convert it first.");
        return new DocumentFile {
            name = Path.GetFileName(full), filePath = full, assetRoot = Path.GetDirectoryName(full),
            content = content, fileVersion = Version(bytes), encoding = encoding,
            lineEnding = LineEnding(content), fileKind = Path.GetExtension(full).Equals(".txt", StringComparison.OrdinalIgnoreCase) ? "text" : "markdown"
        };
    }

    private static string SaveSidecar(string full, string extension)
    {
        // Keep the full random identifier and the recovery extension. A long
        // document name can leave too little room for them on .NET Framework.
        string folder = Path.GetDirectoryName(full);
        string suffix = "." + Guid.NewGuid().ToString("N") + extension;
        string name = Path.GetFileName(full);
        int available = 259 - Path.Combine(folder, "." + suffix).Length;
        if (available <= 0) return Path.Combine(folder, suffix);
        if (name.Length > available) {
            if (Char.IsHighSurrogate(name[available - 1])) available--;
            name = name.Substring(0, available);
        }
        return Path.Combine(folder, "." + name + suffix);
    }

    internal static DocumentFile Save(string path, string content, string encoding, string expectedVersion, Action outputMayHaveCommitted = null)
    {
        string full = FullPath(path);
        if (content == null) throw new DocumentFileError("invalid-request", "Missing document content.");
        if (expectedVersion != null && encoding == null)
            throw new DocumentFileError("encoding-required", "Specify the source encoding when replacing an existing file.");
        Encoding codec = Codec(encoding ?? "utf-8");
        byte[] body;
        try { body = codec.GetBytes(content); }
        catch (EncoderFallbackException) { throw new DocumentFileError("encoding-error", "The selected encoding cannot preserve this text."); }
        byte[] preamble = codec.GetPreamble();
        byte[] bytes = new byte[preamble.Length + body.Length];
        Buffer.BlockCopy(preamble, 0, bytes, 0, preamble.Length);
        Buffer.BlockCopy(body, 0, bytes, preamble.Length, body.Length);
        // Validate before touching any file, including NUL and malformed surrogate input.
        DocumentFile result = Decode(full, bytes, encoding);
        // A leading character may be mistaken for a BOM even when the codec
        // emits no preamble. Never commit a different document as a success.
        if (!String.Equals(result.content, content, StringComparison.Ordinal) || result.encoding != (encoding ?? "utf-8"))
            throw new DocumentFileError("encoding-error", "Reopening this file would change its text or encoding.");
        bool exists = File.Exists(full);
        if ((exists && String.IsNullOrEmpty(expectedVersion)) || (!exists && expectedVersion != null))
            throw new DocumentFileError("conflict", "The file was created or removed outside Malo.");
        if (exists && (File.GetAttributes(full) & FileAttributes.ReadOnly) != 0)
            throw new UnauthorizedAccessException("The file is read-only.");
        string temporary = SaveSidecar(full, ".tmp");
        string backup = exists ? SaveSidecar(full, ".moonreader-backup") : null;
        try
        {
            using (FileStream stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            { stream.Write(bytes, 0, bytes.Length); stream.Flush(true); }
            if (exists)
            {
                if (Version(File.ReadAllBytes(full)) != expectedVersion)
                    throw new DocumentFileError("conflict", "The file changed outside Malo. Reload or save a copy.");
                try { File.Replace(temporary, full, backup); }
                catch {
                    // A partial replacement can already have moved one of the
                    // files. Keep its assets unless the output is known absent.
                    if ((!File.Exists(temporary) || File.Exists(backup)) && outputMayHaveCommitted != null) outputMayHaveCommitted();
                    throw;
                }
                if (outputMayHaveCommitted != null) outputMayHaveCommitted();
                // Windows does not offer an atomic hash-compare-and-replace. Keep
                // the replaced bytes so even a competing rename in this gap is recoverable.
                if (Version(File.ReadAllBytes(backup)) != expectedVersion)
                    throw new DocumentFileError("conflict-recovery", "A concurrent replacement occurred. The replaced file is preserved at the recovery path.", backup);
                result.recoveryPath = backup;
            }
            else {
                try { File.Move(temporary, full); } // Never overwrite a concurrent new file.
                catch {
                    if (!File.Exists(temporary) && outputMayHaveCommitted != null) outputMayHaveCommitted();
                    throw;
                }
                if (outputMayHaveCommitted != null) outputMayHaveCommitted();
            }
            return result;
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }
}
