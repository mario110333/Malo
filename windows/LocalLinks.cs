using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

internal sealed class LocalLinkTarget {
    public string path { get; set; }
    public string fragment { get; set; }
    public bool ignoredQuery { get; set; }
}
internal sealed class LocalLinkInfo {
    public string path { get; set; }
    public string fragment { get; set; }
    public bool ignoredQuery { get; set; }
    public string kind { get; set; }
    public string code { get; set; }
    public bool parentExists { get; set; }
    public string association { get; set; }
    public bool textReadable { get; set; }
}
internal interface ILocalLinkShell {
    string Association(string extension);
    void Open(string path, IntPtr owner);
    string Choose(string path, IntPtr owner);
    void Copy(string path);
}

// One local-target policy for inspect, internal read, picker results and shell actions.
// It does not register applications, import files or read Office/media contents.
internal sealed class LocalLinks {
    private readonly ILocalLinkShell shell;
    private readonly HashSet<string> pending = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static readonly HashSet<string> blocked = new HashSet<string>((
        ".exe .com .scr .cpl .pif .bat .cmd .ps1 .psm1 .psd1 .vbs .vbe .js .jse .wsf .wsh .wsc .sct .hta .msi .msp .mst .msix .msixbundle .appx .appxbundle .appref-ms .application .lnk .url .website .scf .reg .inf .ins .isp .msc .chm .hlp .jar .gadget .diagcab .settingcontent-ms .library-ms .search-ms .desktop .command .sh .bash .py .pyw .rb .pl .theme .themepack"
    ).Split(' '), StringComparer.OrdinalIgnoreCase);
    internal LocalLinks(ILocalLinkShell implementation = null) { shell = implementation ?? new WindowsLocalLinkShell(); }
    internal static LocalLinkTarget Resolve(string source, string link) {
        if (String.IsNullOrWhiteSpace(link) || link.Length > 32767 || Regex.IsMatch(link, @"[\x00-\x1f\x7f]")) throw Error("link-invalid");
        string raw = link.Trim(), fragment = "";
        if (Regex.IsMatch(raw, @"%(?![0-9a-f]{2})", RegexOptions.IgnoreCase)) throw Error("link-encoding");
        int mark = raw.IndexOf('#');
        if (mark >= 0) { fragment = Decode(raw.Substring(mark + 1)); raw = raw.Substring(0, mark); }
        int query = raw.IndexOf('?'); bool ignoredQuery = query >= 0;
        if (query >= 0) raw = raw.Substring(0, query);
        if (raw.StartsWith("file:", StringComparison.OrdinalIgnoreCase)) {
            Uri uri;
            if (!Uri.TryCreate(raw, UriKind.Absolute, out uri) || !uri.IsFile || !String.IsNullOrEmpty(uri.UserInfo)) throw Error("link-invalid");
            if (!String.IsNullOrEmpty(uri.Host) && !uri.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase)) throw Error("link-network-unavailable");
            raw = uri.GetComponents(UriComponents.Path, UriFormat.UriEscaped);
            if (Regex.IsMatch(raw, @"^/[a-z]:[/\\]", RegexOptions.IgnoreCase)) raw = raw.Substring(1);
        } else if (Regex.IsMatch(raw, @"^[a-z][a-z0-9+.-]*:", RegexOptions.IgnoreCase) && !Regex.IsMatch(raw, @"^[a-z]:[/\\]", RegexOptions.IgnoreCase)) throw Error("link-protocol");
        raw = Decode(raw).Replace('/', '\\');
        if (Regex.IsMatch(raw, @"[\x00-\x1f\x7f]")) throw Error("link-invalid");
        if (raw.StartsWith(@"\\") || raw.StartsWith(@"\?\") || raw.StartsWith(@"\.\")) throw Error("link-network-unavailable");
        if (!Regex.IsMatch(raw, @"^[a-z]:\\", RegexOptions.IgnoreCase)) {
            if (raw.StartsWith(@"\") || raw.Contains(":")) throw Error("link-invalid");
            if (String.IsNullOrEmpty(source) || !Regex.IsMatch(source, @"^[a-z]:[/\\]", RegexOptions.IgnoreCase)) throw Error("link-source-required");
            raw = Path.Combine(Path.GetDirectoryName(Path.GetFullPath(source)), raw);
        }
        string full = Path.GetFullPath(raw);
        if (full.Length > 32767 || full.Substring(2).Contains(":") || full.IndexOfAny(new[] { '<', '>', '"', '|', '?', '*' }) >= 0) throw Error("link-invalid");
        foreach (string segment in full.Substring(3).Split('\\')) {
            if (segment.EndsWith(".") || segment.EndsWith(" ") || Regex.IsMatch(segment, @"^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)", RegexOptions.IgnoreCase)) throw Error("link-invalid");
        }
        return new LocalLinkTarget { path = full, fragment = fragment, ignoredQuery = ignoredQuery };
    }
    private static string Decode(string value) {
        if (Regex.IsMatch(value, @"%(?![0-9a-f]{2})", RegexOptions.IgnoreCase)) throw Error("link-encoding");
        return Uri.UnescapeDataString(value);
    }
    private static DocumentFileError Error(string code) { return new DocumentFileError(code, code); }
    internal static void ValidateLocalParents(string path) {
        string root = Path.GetPathRoot(path);
        if (new DriveInfo(root).DriveType == DriveType.Network) throw Error("link-network-unavailable");
        string cursor = root;
        foreach (string segment in path.Substring(root.Length).Split('\\')) {
            if (String.IsNullOrEmpty(segment)) continue;
            cursor = Path.Combine(cursor, segment);
            FileAttributes attributes;
            try { attributes = File.GetAttributes(cursor); }
            catch (FileNotFoundException) { return; }
            catch (DirectoryNotFoundException) { return; }
            if (((int)attributes & (0x1000 | 0x40000 | 0x400000)) != 0) throw Error("link-cloud-unavailable");
            if ((attributes & FileAttributes.ReparsePoint) != 0) throw Error("link-reparse-unavailable");
        }
    }
    internal LocalLinkInfo Inspect(string source, string link) {
        LocalLinkTarget target = Resolve(source, link);
        var result = new LocalLinkInfo { path = target.path, fragment = target.fragment, ignoredQuery = target.ignoredQuery, kind = "missing", association = "none" };
        try {
            ValidateLocalParents(target.path);
            result.parentExists = Directory.Exists(Path.GetDirectoryName(target.path));
            FileAttributes attributes = File.GetAttributes(target.path);
            if ((attributes & FileAttributes.Directory) != 0) { result.kind = "folder"; result.association = "other"; return result; }
            result.kind = "file";
            string extension = Path.GetExtension(target.path);
            if (blocked.Contains(extension)) { result.kind = "blocked"; result.code = "link-executable-blocked"; return result; }
            // Validate an executable header without reading a whole data file.
            uint binary;
            // Windows also reports arbitrary text starting with MZ as DOS. Check
            // that header below instead of rejecting an ordinary text file.
            if (WindowsLocalLinkShell.GetBinaryType(target.path, out binary) && binary != 1) { result.kind = "blocked"; result.code = "link-executable-blocked"; return result; }
            using (var stream = new FileStream(target.path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
                var header = new byte[64]; int count = stream.Read(header, 0, header.Length);
                if (count >= 28 && header[0] == 'M' && header[1] == 'Z') {
                    int pages = BitConverter.ToUInt16(header, 4), last = BitConverter.ToUInt16(header, 2), paragraphs = BitConverter.ToUInt16(header, 8);
                    long imageLength = (pages - 1L) * 512 + (last == 0 ? 512 : last);
                    if (pages > 0 && last < 512 && paragraphs >= 2 && paragraphs * 16L <= imageLength && imageLength <= stream.Length) { result.kind = "blocked"; result.code = "link-executable-blocked"; return result; }
                    long offset = count == 64 ? BitConverter.ToUInt32(header, 60) : stream.Length;
                    if (offset >= 64 && offset <= stream.Length - 4) {
                        stream.Position = offset; int first = stream.ReadByte(), second = stream.ReadByte();
                        if (first == 'P' && second == 'E' || first == 'N' && second == 'E' || first == 'L' && (second == 'E' || second == 'X')) { result.kind = "blocked"; result.code = "link-executable-blocked"; return result; }
                    }
                }
            }
            result.textReadable = extension.Equals(".md", StringComparison.OrdinalIgnoreCase) || extension.Equals(".markdown", StringComparison.OrdinalIgnoreCase) || extension.Equals(".txt", StringComparison.OrdinalIgnoreCase);
            string application = shell.Association(extension);
            result.association = String.IsNullOrEmpty(application) ? "none" : Path.GetFileName(application).Equals("Malo.exe", StringComparison.OrdinalIgnoreCase) || Path.GetFileName(application).Equals("MoonReader.exe", StringComparison.OrdinalIgnoreCase) ? "self" : "other";
        } catch (FileNotFoundException) { result.code = "not-found"; }
        catch (DirectoryNotFoundException) { result.code = "not-found"; }
        catch (UnauthorizedAccessException) { result.kind = "unavailable"; result.code = "access-denied"; }
        catch (DocumentFileError error) { result.kind = "unavailable"; result.code = error.Code; }
        return result;
    }
    internal string Dispatch(string source, string link, string action, IntPtr owner) {
        LocalLinkInfo target = Inspect(source, link);
        string key = target.path + "\n" + action;
        if (!pending.Add(key)) throw Error("link-busy");
        try {
            if (action == "copy") { shell.Copy(target.path); return "copied"; }
            if (action == "reveal") {
                if (!target.parentExists) throw Error("link-parent-unavailable");
                shell.Open(Path.GetDirectoryName(target.path), owner); return "handed-off";
            }
            if (target.kind != "file" && target.kind != "folder") throw Error(target.code ?? "not-found");
            if (action == "choose") {
                if (target.kind != "file") throw Error("link-no-open-with");
                return shell.Choose(target.path, owner);
            }
            if (action != "default") throw Error("invalid-request");
            if (target.association == "self") throw Error("link-default-is-malo");
            if (target.kind == "file" && target.association == "none") throw Error("link-no-association");
            shell.Open(target.path, owner); return "handed-off";
        } finally { pending.Remove(key); }
    }
    internal static string Reference(string source, string destination, bool absolute) {
        var target = new Uri(Path.GetFullPath(destination));
        if (!absolute && !String.IsNullOrEmpty(source)) {
            var basis = new Uri(Path.GetDirectoryName(Path.GetFullPath(source)).TrimEnd('\\') + "\\");
            Uri relative = basis.MakeRelativeUri(target);
            return (relative.IsAbsoluteUri ? relative.AbsoluteUri : relative.OriginalString).Replace("(", "%28").Replace(")", "%29");
        }
        return target.AbsoluteUri.Replace("(", "%28").Replace(")", "%29");
    }
}


// UI thread owns the session, while workers use a fixed snapshot of roots.
// Revocation also invalidates replies that have already left the worker queue.
internal sealed class SpaceScope {
    internal readonly HashSet<string> Roots = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    internal readonly HashSet<string> Pending = new HashSet<string>(StringComparer.Ordinal);
    private bool revoked;
    // Only a single live traversal per entry. No directory handle is held
    // across requests. A continuation cannot cross a revoke or a new scan.
    private SpaceReader.DirectoryScan listing;
    private string cursor;
    internal SpaceReader.DirectoryScan TakePage(string after) {
        Check();
        if (after == null) listing = new SpaceReader.DirectoryScan(new List<string>(Roots).ToArray());
        else if (listing == null || after != cursor) throw new OperationCanceledException();
        cursor = null;
        return listing;
    }
    internal void FinishPage(SpaceReader.DirectoryScan scan, string next) {
        Check();
        if (listing != scan) throw new OperationCanceledException();
        cursor = next;
        if (next == null) listing = null;
    }
    internal void Abandon(SpaceReader.DirectoryScan scan) {
        if (listing == scan) { listing = null; cursor = null; }
    }
    internal void Allow(string folder) {
        Check();
        if (Roots.Count >= 32 && !Roots.Contains(folder)) throw new DocumentFileError("outside-scope", "Too many selected folders.");
        if (Roots.Add(folder)) listing = null;
    }
    internal void Revoke(Action<string> cancel) {
        revoked = true;
        listing = null;
        Roots.Clear();
        foreach (string id in new List<string>(Pending)) cancel(id);
    }
    internal void Check() {
        if (revoked) throw new OperationCanceledException();
    }
}

// Exploration never imports a target or registers it as a writable document.
// Grants are local to a ReaderForm and keyed by the actual entry document.
internal static class SpaceReader {
    internal const int MaxItems = 16;
    private const int FileLimit = 2 * 1024 * 1024;
    private const int BatchLimit = 4 * 1024 * 1024;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandleW(Microsoft.Win32.SafeHandles.SafeFileHandle file, StringBuilder path, uint size, uint flags);

    private static DocumentFileError Fail(string code) { return new DocumentFileError(code, code); }
    private static bool Markdown(string path) {
        string extension = Path.GetExtension(path);
        return String.Equals(extension, ".md", StringComparison.OrdinalIgnoreCase)
            || String.Equals(extension, ".markdown", StringComparison.OrdinalIgnoreCase);
    }

    // The issuing document and picker supply plain Windows paths, not URLs.
    internal static string Absolute(string path) {
        if (String.IsNullOrEmpty(path) || !Regex.IsMatch(path, @"^[a-zA-Z]:[\\/]") ||
            path.IndexOf('?') >= 0 || path.Length > 32767) throw Fail("link-invalid");
        return LocalLinks.Resolve(null, path.Replace("%", "%25").Replace("#", "%23")).path;
    }

    internal static string Entry(string path) {
        string entry = Absolute(path);
        if (!Markdown(entry)) throw Fail("unsupported-format");
        return entry;
    }

    internal static string CheckedFolder(string path) {
        string root = Absolute(path);
        if (root.Length <= 3) throw Fail("outside-scope");
        LocalLinks.ValidateLocalParents(root);
        if (!Directory.Exists(root)) throw Fail("not-found");
        return root.TrimEnd('\\');
    }

    internal static bool Inside(string file, string root) {
        if (String.IsNullOrEmpty(root)) return false;
        string dir = root.TrimEnd('\\', '/') + "\\";
        // A file at drive root doesn't implicitly authorize every subdirectory.
        return dir.Length > 3 ? file.StartsWith(dir, StringComparison.OrdinalIgnoreCase)
            : String.Equals(Path.GetDirectoryName(file), dir, StringComparison.OrdinalIgnoreCase);
    }

    private static bool Allowed(string file, string basis, string[] roots) {
        if (Inside(file, basis)) return true;
        foreach (string root in roots) if (Inside(file, root)) return true;
        return false;
    }

    private static void CheckHandle(Microsoft.Win32.SafeHandles.SafeFileHandle handle, string expected) {
        var name = new StringBuilder(Math.Max(320,expected.Length + 8));
        uint count = GetFinalPathNameByHandleW(handle, name, (uint)name.Capacity, 0);
        if (count == 0 || count >= name.Capacity ||
            !String.Equals(name.ToString(), @"\\?\" + expected, StringComparison.OrdinalIgnoreCase))
            throw Fail("link-reparse-unavailable");
    }


    // Enumerate names only after a picker grant. An entry's parent is a boundary
    // for reading explicit hrefs, never a grant for recursive enumeration.
    internal sealed class Listing {
        public string[] roots { get; set; }
        public string[] paths { get; set; }
        public int skipped { get; set; }
        public int inaccessible { get; set; }
        public string next { get; set; }
        public bool limited { get; set; }
    }
    internal const int MaxPaths = 32768;
    internal const int PagePaths = 1024;
    private const int MaxVisits = 100000;
    private const int MaxDepth = 48;
    private const int MaxPathChars = 4 * 1024 * 1024;
    private static readonly HashSet<string> IgnoreDirectories = new HashSet<string>(
        new[] { ".git", ".hg", ".svn", "node_modules", ".pnpm-store", ".venv", "__pycache__" },
        StringComparer.OrdinalIgnoreCase);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(
        string name, uint access, FileShare share, IntPtr security, uint creation, uint flags, IntPtr template);

    internal sealed class DirectoryScan {
        private readonly string[] roots;
        private readonly HashSet<string> paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private readonly HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private readonly Queue<KeyValuePair<string, int>> pending = new Queue<KeyValuePair<string, int>>();
        private readonly Queue<string> ready = new Queue<string>();
        private int visits, characters, skipped, inaccessible;
        private bool limited, depthLimited;

        internal DirectoryScan(string[] granted) {
            roots = granted;
            foreach (string root in roots) pending.Enqueue(new KeyValuePair<string, int>(root, 0));
        }
        private void Enumerate(KeyValuePair<string, int> item, System.Threading.CancellationToken token) {
            if (!seen.Add(item.Key)) return;
            try {
                string directory = CheckedFolder(item.Key);
                // Names are collected under a verified directory handle. Future
                // pages reopen and validate queued paths, never trusting old handles.
                using (var handle = CreateFileW(directory, 0x80, FileShare.ReadWrite,
                    IntPtr.Zero, 3, 0x02000000 | 0x00200000, IntPtr.Zero)) {
                    if (handle.IsInvalid) { inaccessible++; return; }
                    CheckHandle(handle, directory);
                    LocalLinks.ValidateLocalParents(directory);
                    foreach (FileSystemInfo child in new DirectoryInfo(directory).EnumerateFileSystemInfos()) {
                        token.ThrowIfCancellationRequested();
                        if (++visits > MaxVisits) { limited = true; break; }
                        FileAttributes flags = child.Attributes;
                        bool folder = (flags & FileAttributes.Directory) != 0;
                        if (!folder && !Markdown(child.Name)) continue;
                        if ((flags & (FileAttributes.Hidden | FileAttributes.System | FileAttributes.ReparsePoint)) != 0 ||
                            ((int)flags & (0x1000 | 0x40000 | 0x400000)) != 0 ||
                            (folder && IgnoreDirectories.Contains(child.Name))) {
                            skipped++;
                            continue;
                        }
                        if (folder) {
                            if (item.Value >= MaxDepth) { depthLimited = true; skipped++; continue; }
                            pending.Enqueue(new KeyValuePair<string, int>(child.FullName, item.Value + 1));
                        } else if (!paths.Contains(child.FullName)) {
                            if (paths.Count >= MaxPaths || child.FullName.Length > MaxPathChars - characters) {
                                limited = true;
                                break;
                            }
                            characters += child.FullName.Length;
                            paths.Add(child.FullName);
                            ready.Enqueue(child.FullName);
                        }
                    }
                }
            } catch (IOException) { inaccessible++; }
              catch (UnauthorizedAccessException) { inaccessible++; }
        }

        internal Listing Next(System.Threading.CancellationToken token) {
            token.ThrowIfCancellationRequested();
            // Bound the work even if every directory visited is empty.
            for (int i = 0; i < 256 && pending.Count > 0 && ready.Count < PagePaths && !limited; i++) {
                token.ThrowIfCancellationRequested();
                Enumerate(pending.Dequeue(), token);
            }
            token.ThrowIfCancellationRequested();
            var page = new List<string>(PagePaths);
            int size = 0;
            while (page.Count < PagePaths && ready.Count > 0 && size + ready.Peek().Length <= 256 * 1024) {
                size += ready.Peek().Length;
                page.Add(ready.Dequeue());
            }
            page.Sort(StringComparer.OrdinalIgnoreCase);
            bool more = ready.Count > 0 || (!limited && pending.Count > 0);
            return new Listing {
                roots = roots, paths = page.ToArray(), skipped = skipped, inaccessible = inaccessible,
                limited = limited || depthLimited, next = more ? Guid.NewGuid().ToString("N") : null
            };
        }
    }

    // Explicit open uses the normal text-file policy, including blocked binary
    // headers. Only the caller on the UI thread can grant after a final scope check.
    internal static string Open(string entryPath, string targetPath, string[] roots, LocalLinks links, System.Threading.CancellationToken token) {
        token.ThrowIfCancellationRequested();
        string entry = Entry(entryPath), target = Entry(targetPath);
        if (!Allowed(target, Path.GetDirectoryName(entry), roots)) throw Fail("outside-scope");
        LocalLinks.ValidateLocalParents(entry);
        LocalLinks.ValidateLocalParents(target);
        using (var stream = new FileStream(target, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            CheckHandle(stream.SafeFileHandle, target);
            var info = links.Inspect(entry, target.Replace("%", "%25").Replace("#", "%23"));
            if (info.kind != "file" || !info.textReadable || !String.Equals(info.path, target, StringComparison.OrdinalIgnoreCase))
                throw Fail(info.code ?? "link-not-readable");
            token.ThrowIfCancellationRequested();
            return target;
        }
    }

    private static object ReadFile(LocalLinkTarget target, ref int remaining, System.Threading.CancellationToken token) {
        LocalLinks.ValidateLocalParents(target.path);
        byte[] bytes;
        using (var stream = new FileStream(target.path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete)) {
            CheckHandle(stream.SafeFileHandle, target.path);
            long length = stream.Length;
            if (length > FileLimit) throw Fail("too-large");
            if (length > remaining) throw Fail("batch-limit");
            bytes = new byte[(int)length];
            remaining -= bytes.Length;
            for (int offset = 0; offset < bytes.Length;) {
                token.ThrowIfCancellationRequested();
                int n = stream.Read(bytes, offset, Math.Min(65536, bytes.Length - offset));
                if (n == 0) throw Fail("read-failed");
                offset += n;
            }
        }
        token.ThrowIfCancellationRequested();
        DocumentFile doc = DocumentFiles.Decode(target.path, bytes, null);
        return new { path = target.path, content = doc.content, fragment = target.fragment, version = doc.fileVersion };
    }

    internal static object[] Read(string entryPath, string sourcePath, string[] links, string[] roots, System.Threading.CancellationToken token) {
        token.ThrowIfCancellationRequested();
        string entry = Entry(entryPath), source = Entry(sourcePath), basis = Path.GetDirectoryName(entry);
        if (links == null || links.Length < 1 || links.Length > MaxItems) throw Fail("invalid-request");
        if (!Allowed(source, basis, roots)) throw Fail("outside-scope");
        LocalLinks.ValidateLocalParents(entry);
        if (!String.Equals(source, entry, StringComparison.OrdinalIgnoreCase)) LocalLinks.ValidateLocalParents(source);
        var result = new object[links.Length];
        int remaining = BatchLimit;
        for (int i = 0; i < links.Length; i++) {
            token.ThrowIfCancellationRequested();
            string path = links[i] ?? "";
            try {
                var target = LocalLinks.Resolve(source, path);
                path = target.path;
                if (!Markdown(path)) throw Fail("unsupported-format");
                if (!Allowed(path, basis, roots)) throw Fail("outside-scope");
                result[i] = ReadFile(target, ref remaining, token);
            } catch (Exception error) {
                if (error is OperationCanceledException || error is OutOfMemoryException) throw;
                string code = error is DocumentFileError ? ((DocumentFileError)error).Code :
                    error is FileNotFoundException || error is DirectoryNotFoundException ? "not-found" :
                    error is UnauthorizedAccessException ? "access-denied" :
                    error is ArgumentException || error is NotSupportedException || error is PathTooLongException ? "link-invalid" : "read-failed";
                result[i] = new { path = path.Length <= 32767 ? path : "", error = code };
                if (code == "batch-limit") {
                    for (int j = i + 1; j < links.Length; j++) result[j] = new { path = "", error = code };
                    break;
                }
            }
        }
        token.ThrowIfCancellationRequested();
        return result;
    }
}

internal sealed class WindowsLocalLinkShell : ILocalLinkShell {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "GetBinaryTypeW")]
    internal static extern bool GetBinaryType(string path, out uint type);
    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
    private static extern int AssocQueryString(uint flags, uint query, string association, string extra, StringBuilder output, ref uint length);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct OpenAsInfo { public string file; public string fileClass; public uint flags; }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHOpenWithDialog(IntPtr owner, ref OpenAsInfo info);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ShellInfo {
        public uint size, mask; public IntPtr owner; public string verb, file, parameters, directory; public int show;
        public IntPtr instance, idList; public string fileClass; public IntPtr classKey; public uint hotKey; public IntPtr icon, process;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool ShellExecuteEx(ref ShellInfo info);
    public string Association(string extension) {
        if (String.IsNullOrEmpty(extension)) return null;
        // ASSOCSTR_EXECUTABLE preserves self detection; packaged defaults may
        // expose only ASSOCSTR_APPID, without a traditional executable command.
        foreach (uint query in new uint[] { 2, 21 }) {
            uint length = 32768; var value = new StringBuilder((int)length);
            if (AssocQueryString(0x400, query, extension, "open", value, ref length) == 0 && value.Length > 0) return value.ToString();
        }
        return null;
    }
    public void Open(string path, IntPtr owner) {
        var info = new ShellInfo { size = (uint)Marshal.SizeOf(typeof(ShellInfo)), mask = 0x400 | 0x100, owner = owner, verb = "open", file = path, directory = Path.GetDirectoryName(path), show = 1 };
        // No command line or fragment/query is supplied. Success acknowledges only shell handoff.
        if (!ShellExecuteEx(ref info)) {
            int error = Marshal.GetLastWin32Error();
            throw new DocumentFileError(error == 1155 ? "link-no-association" : error == 5 ? "access-denied" : error == 2 || error == 3 ? "not-found" : "link-launch-failed", "System handoff failed.");
        }
    }
    public string Choose(string path, IntPtr owner) {
        var info = new OpenAsInfo { file = path, flags = 4 };
        int result = SHOpenWithDialog(owner, ref info);
        if (result == unchecked((int)0x800704c7) || result == unchecked((int)0x80004004)) return "cancelled";
        if (result < 0) throw new DocumentFileError("link-chooser-failed", "System application chooser failed.");
        return "chooser-returned";
    }
    public void Copy(string path) { Clipboard.SetText(path); }
}
