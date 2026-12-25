using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal static class OutputFileIdentityTests
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CreateHardLinkW(string name, string existing, IntPtr security);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

    private static readonly List<object> results = new List<object>();
    private static int assertions, failed;
    private static string fixtures;
    private static string selectedGroup;

    private static void Assert(bool value, string message)
    {
        assertions++;
        if (!value) throw new Exception(message);
    }
    private static string CaseDirectory(string name)
    {
        string path = Path.Combine(fixtures, name);
        Directory.CreateDirectory(path);
        return path;
    }
    private static void HardLink(string alias, string original)
    {
        if (!CreateHardLinkW(alias, original, IntPtr.Zero)) {
            int error = Marshal.GetLastWin32Error();
            throw new Win32Exception(error, "isolated-test-hardlink-native-error-" + error);
        }
    }
    private static bool IoRejected(Action action)
    {
        try { action(); return false; }
        catch (IOException) { return true; }
    }
    private static void ExpectInvalid(string path)
    {
        bool rejected = false;
        try { OutputFileIdentity.ValidatePath(path); }
        catch (ArgumentException) { rejected = true; }
        Assert(rejected, "invalid path must fail before opening: " + path);
    }
    private static void Run(string name, Action work)
    {
        if (selectedGroup == "Hardlinks" && name != "actual-file-id-hardlinks-and-equal-byte-copy" &&
            name != "guard-is-per-opened-name-and-does-not-lock-all-hardlink-entries") return;
        if (selectedGroup == "Paths" && name != "ordinary-local-path-validation-rejects-ambiguous-or-device-names") return;
        int before = assertions;
        try {
            work();
            results.Add(new { name = name, passed = true, assertions = assertions - before });
            Console.WriteLine("PASS " + name);
        } catch (Exception error) {
            failed++;
            var nativeFailure = error as Win32Exception;
            results.Add(new { name = name, passed = false, assertions = assertions - before,
                nativeErrorCode = nativeFailure == null ? (int?)null : nativeFailure.NativeErrorCode, error = error.ToString() });
            Console.WriteLine("FAIL " + name + ": " + error);
        }
    }

    public static int Main(string[] args)
    {
        if (args.Length != 3 || (args[2] != "All" && args[2] != "Hardlinks" && args[2] != "Paths")) throw new ArgumentException("owned run directory, marker token and selected group required");
        selectedGroup = args[2];
        string root = Path.GetFullPath(args[0]);
        if (!Directory.Exists(root) || (File.GetAttributes(root) & FileAttributes.ReparsePoint) != 0 ||
            File.ReadAllText(Path.Combine(root, ".owner")).Trim() != args[1]) throw new Exception("owned root marker mismatch");
        fixtures = Path.Combine(root, "fixtures");
        if (Directory.Exists(fixtures) || File.Exists(fixtures)) throw new Exception("fresh fixture root required");
        Directory.CreateDirectory(fixtures);

        Run("actual-file-id-hardlinks-and-equal-byte-copy", delegate {
            string folder = CaseDirectory("identity"), source = Path.Combine(folder, "source.md"), alias = Path.Combine(folder, "alias.docx"), copy = Path.Combine(folder, "copy.md");
            File.WriteAllText(source, "isolated-original\u4e2d\u6587"); File.Copy(source, copy); HardLink(alias, source);
            using (var first = OutputFileIdentity.Open(source, false, false))
            using (var second = OutputFileIdentity.Open(alias, false, false))
            using (var other = OutputFileIdentity.Open(copy, false, false)) {
                Assert(first.IdentityKey == second.IdentityKey, "hard links must have the same complete identity");
                Assert(first.IdentityKey != other.IdentityKey, "equal bytes in independent files must have different identity");
                Assert(!first.IsDirectory && first.FilePath == source, "file path and actual type");
                Assert(first.FinalPath.StartsWith(@"\\?\Volume{", StringComparison.OrdinalIgnoreCase), "normalized volume GUID final path required");
                string suffix = first.IdentityKey.Substring(first.IdentityKey.LastIndexOf('|') + 1);
                Assert(suffix.Length == 49 && suffix[16] == ':', "64-bit volume serial and all 128 file-ID bits retained");
                Console.WriteLine("IDENTITY " + new JavaScriptSerializer().Serialize(new { source = first.IdentityKey, alias = second.IdentityKey, copy = other.IdentityKey, finalPath = first.FinalPath }));
            }
        });

        Run("rename-guard-protects-held-name-without-blocking-unrelated-replace", delegate {
            string folder = CaseDirectory("guard"), source = Path.Combine(folder, "source.md"), prepared = Path.Combine(folder, "prepared.docx"), backup = Path.Combine(folder, "backup.md");
            File.WriteAllText(source, "kept-source"); File.WriteAllText(prepared, "candidate");
            var guard = OutputFileIdentity.Open(source, false, true);
            try {
                Assert(IoRejected(delegate { File.Replace(prepared, source, backup); }), "held source name must reject direct Replace");
                Assert(IoRejected(delegate { File.Move(source, source + ".moved"); }), "held source name must reject rename");
                Assert(File.ReadAllText(source) == "kept-source" && File.ReadAllText(prepared) == "candidate" && !File.Exists(backup), "rejection must preserve original and prepared bytes");
                string delivery = Path.Combine(folder, "unrelated.docx"), next = Path.Combine(folder, "unrelated-next.docx"), previous = Path.Combine(folder, "unrelated-backup.docx");
                File.WriteAllText(delivery, "old"); File.WriteAllText(next, "new");
                File.Replace(next, delivery, previous);
                Assert(File.ReadAllText(delivery) == "new" && File.ReadAllText(previous) == "old", "unrelated replacement remains possible");
            } finally { guard.Dispose(); guard.Dispose(); }
            File.Move(source, source + ".released");
            Assert(File.Exists(source + ".released"), "disposing the exact guard releases rename protection");
            File.Replace(prepared, source + ".released", backup);
            Assert(File.ReadAllText(source + ".released") == "candidate" && File.ReadAllText(backup) == "kept-source", "replace succeeds after guard release");
        });

        Run("guard-is-per-opened-name-and-does-not-lock-all-hardlink-entries", delegate {
            string folder = CaseDirectory("hardlink-boundary"), source = Path.Combine(folder, "source.md"), alias = Path.Combine(folder, "alias.docx"), prepared = Path.Combine(folder, "prepared.docx"), backup = Path.Combine(folder, "backup.md");
            File.WriteAllText(source, "original"); HardLink(alias, source); File.WriteAllText(prepared, "new-alias");
            using (var guard = OutputFileIdentity.Open(source, false, true)) {
                // This known NTFS counterexample is intentionally asserted. A
                // caller must not mistake one guard for all names of an ID.
                File.Replace(prepared, alias, backup);
                Assert(File.ReadAllText(source) == "original" && File.ReadAllText(alias) == "new-alias", "replacing another hardlink entry must not be described as blocked");
                using (var aliasNow = OutputFileIdentity.Open(alias, false, false))
                using (var oldAlias = OutputFileIdentity.Open(backup, false, false)) {
                    Assert(aliasNow.IdentityKey != guard.IdentityKey, "alias now names a different file");
                    Assert(oldAlias.IdentityKey == guard.IdentityKey, "backup retains the old linked identity");
                }
            }
        });

        Run("preexisting-delete-access-fails-guard-acquisition-closed", delegate {
            string folder = CaseDirectory("delete-owner"), source = Path.Combine(folder, "source.md"); File.WriteAllText(source, "kept");
            using (SafeFileHandle deleteOwner = CreateFileW(source, 0x00010000u, 7, IntPtr.Zero, 3, 0, IntPtr.Zero)) {
                if (deleteOwner.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error(), "test-delete-handle");
                bool rejected = false;
                try { using (var unexpected = OutputFileIdentity.Open(source, false, true)) { } }
                catch (Win32Exception error) { rejected = error.NativeErrorCode == 32; }
                Assert(rejected, "guard must fail with the real sharing violation, not return unknown as success");
                using (var metadata = OutputFileIdentity.Open(source, false, false)) Assert(metadata.IdentityKey.Length > 0, "metadata mode remains identity-only");
            }
            using (var acquired = OutputFileIdentity.Open(source, false, true)) Assert(acquired.IdentityKey.Length > 0, "guard acquisition recovers after existing DELETE handle release");
            File.Move(source, source + ".released");
            Assert(File.Exists(source + ".released"), "failed acquisition and successful guard release leave no lock");
        });

        Run("directory-guard-validates-type-and-releases-directory-name", delegate {
            string folder = CaseDirectory("directory"), source = Path.Combine(folder, "parent"); Directory.CreateDirectory(source);
            File.WriteAllText(Path.Combine(source, "child.md"), "child");
            using (var guard = OutputFileIdentity.Open(source + "\\", true, true)) {
                Assert(guard.IsDirectory && guard.FilePath == source, "directory trailing separator normalized");
                Assert(IoRejected(delegate { Directory.Move(source, source + "-moved"); }), "held directory name rejects rename");
                Assert(File.ReadAllText(Path.Combine(source, "child.md")) == "child", "directory guard does not read or replace child contents");
            }
            Directory.Move(source, source + "-released");
            Assert(Directory.Exists(source + "-released"), "directory guard releases on dispose");
        });

        Run("metadata-only-mode-does-not-claim-rename-protection", delegate {
            string folder = CaseDirectory("metadata"), source = Path.Combine(folder, "source.md"), renamed = Path.Combine(folder, "renamed.md");
            File.WriteAllText(source, "metadata");
            using (var identity = OutputFileIdentity.Open(source, false, false)) {
                File.Move(source, renamed);
                using (var current = OutputFileIdentity.Open(renamed, false, false)) Assert(identity.IdentityKey == current.IdentityKey, "identity follows the object despite metadata-mode rename");
                Assert(identity.FilePath == source && identity.FinalPath.EndsWith("source.md", StringComparison.OrdinalIgnoreCase), "readonly paths are captured observations, not a live path monitor");
            }
        });

        Run("missing-and-type-mismatch-throw-and-release-failed-guards", delegate {
            string folder = CaseDirectory("failure"), source = Path.Combine(folder, "source.md"), directory = Path.Combine(folder, "directory");
            File.WriteAllText(source, "failure"); Directory.CreateDirectory(directory);
            bool missing = false;
            try { using (var absent = OutputFileIdentity.Open(Path.Combine(folder, "missing.md"), false, true)) { } }
            catch (Win32Exception error) { missing = error.NativeErrorCode == 2 || error.NativeErrorCode == 3; }
            Assert(missing, "missing source must throw actual native not-found, not fabricate absence identity");
            Assert(IoRejected(delegate { using (var wrong = OutputFileIdentity.Open(source, true, true)) { } }), "file cannot be accepted as directory");
            File.Move(source, source + ".released");
            Assert(File.Exists(source + ".released"), "file-type failure releases acquired read/no-delete handle");
            Assert(IoRejected(delegate { using (var wrong = OutputFileIdentity.Open(directory, false, true)) { } }), "directory cannot be accepted as file");
            Directory.Move(directory, directory + "-released");
            Assert(Directory.Exists(directory + "-released"), "directory-type failure releases acquired read/no-delete handle");
        });

        Run("ordinary-local-path-validation-rejects-ambiguous-or-device-names", delegate {
            string folder = CaseDirectory("validation");
            string[] invalid = new[] { null, "", " ", "relative.md", @"C:relative.md", @"\root-relative.md", @"\\server\share\source.md",
                @"\\?\C:\source.md", @"\\.\NUL", @"\??\C:\source.md", folder + @"\source.md:stream", folder + @"\a\..\source.md",
                folder + @"\.\source.md", folder + @"\\source.md", folder + @"\dot.\source.md", folder + @"\space \source.md",
                folder + @"\CON.txt", folder + @"\CON .txt", folder + @"\NUL .md", folder + @"\LPT1", folder + @"\COM\u00b9.md".Replace("\\u00b9", "\u00b9"), folder + @"\CONIN$",
                folder + @"\source.md\", folder + @"\invalid?.md", folder + "\\nul\0.md", @"C:\" + new String('x', 260) };
            foreach (string path in invalid) ExpectInvalid(path);
            string absent = Path.Combine(folder, "not-yet-created.md");
            Assert(OutputFileIdentity.ValidatePath(absent.Replace('\\', '/')) == absent, "same syntax validator supports nonexistent file names without opening them");
            Assert(!File.Exists(absent), "validation creates no file");
            string unicode = Path.Combine(folder, "\u8eab\u4efd-\u00e9.md"); File.WriteAllText(unicode, "unicode");
            using (var normal = OutputFileIdentity.Open(unicode, false, false))
            using (var slash = OutputFileIdentity.Open(unicode.Replace('\\', '/'), false, false)) {
                Assert(normal.IdentityKey == slash.IdentityKey && normal.FilePath == slash.FilePath, "ordinary unicode and slash spelling preserve identity");
            }
        });

        Run("all-test-guard-lifetimes-end-before-owned-fixture-rename", delegate {
            string released = fixtures + "-released";
            Directory.Move(fixtures, released);
            Assert(Directory.Exists(released) && !Directory.Exists(fixtures), "owned fixture tree remains available after all guard scopes");
            fixtures = released;
        });

        var report = new { root = root, fixtureRoot = fixtures, group = selectedGroup, total = results.Count, passed = results.Count - failed, failed = failed,
            assertions = assertions, checks = results, helperOnly = true, productIntegrated = false,
            applicationProcessesCreated = 0, fixturesRetained = true, handlesDisposedByScopes = true };
        string json = new JavaScriptSerializer().Serialize(report);
        File.WriteAllText(Path.Combine(root, "results.json"), json);
        Console.WriteLine(json);
        return failed == 0 ? 0 : 1;
    }
}
