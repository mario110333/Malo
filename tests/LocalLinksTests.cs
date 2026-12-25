using System;
using System.IO;
using System.Collections.Generic;

internal static class LocalLinksTests {
    private sealed class Shell : ILocalLinkShell {
        internal string app = "Reader.exe", choice = "cancelled", failure; internal int opened, chosen, copied;
        public string Association(string extension) { return app; }
        public void Open(string path, IntPtr owner) { if (failure != null) throw new DocumentFileError(failure, failure); opened++; }
        public string Choose(string path, IntPtr owner) { chosen++; return choice; }
        public void Copy(string path) { copied++; }
    }
    private static void Equal(object actual, object expected) { if (!Object.Equals(actual, expected)) throw new Exception("Expected " + expected + "; received " + actual); }
    private static void Reject(Action work, string code) { try { work(); } catch (DocumentFileError error) { Equal(error.Code, code); return; } throw new Exception("Expected rejection: " + code); }
    public static int Main(string[] args) {
        try { return args.Length > 0 && args[0] == "--inspect-associations" ? InspectAssociations(args) : Run(args); }
        catch (Exception error) { Console.Error.WriteLine(error.GetType().Name + ": " + error.Message); return 1; }
    }
    // Explicit host integration mode: inspect existing fixtures without invoking
    // any shell action, picker, association registration or file write.
    private static int InspectAssociations(string[] args) {
        if (args.Length < 3 || args.Length % 2 != 1) throw new Exception("Expected file/association pairs.");
        var links = new LocalLinks();
        for (int index = 1; index < args.Length; index += 2) {
            string path = Path.GetFullPath(args[index]);
            LocalLinkInfo info = links.Inspect(null, new Uri(path).AbsoluteUri);
            Equal(info.kind, "file");
            Console.WriteLine(Path.GetExtension(path) + ": " + info.association + " (expected " + args[index + 1] + ")");
            Equal(info.association, args[index + 1]);
        }
        return 0;
    }
    private static int Run(string[] args) {
        string root = Path.GetFullPath(args[0]); Directory.CreateDirectory(root);
        var shell = new Shell(); var links = new LocalLinks(shell); string source = Path.Combine(root, "Source", "same.md");
        Directory.CreateDirectory(Path.GetDirectoryName(source)); File.WriteAllText(source, "# unchanged source");
        string spaced = Path.Combine(root, "中文 # 100%.csv"); File.WriteAllText(spaced, "a,b\n1,2");
        string encoded = "../" + Uri.EscapeDataString(Path.GetFileName(spaced));
        Equal(LocalLinks.Resolve(source, encoded + "#page=2").path, spaced);
        Equal(LocalLinks.Resolve(source, encoded + "#page=2").fragment, "page=2");
        Equal(LocalLinks.Resolve(null, new Uri(spaced).AbsoluteUri).path, spaced);
        Equal(LocalLinks.Resolve(null, spaced.Replace("%", "%25").Replace("#", "%23")).path, spaced);
        Equal(LocalLinks.Resolve(source, "same.md?ignored=1#x").ignoredQuery, true);
        Equal(LocalLinks.Resolve(source, "literal%2523.md").path, Path.Combine(root, "Source", "literal%23.md"));
        Reject(() => LocalLinks.Resolve(null, "same.md"), "link-source-required");
        foreach (string uri in new[] { "javascript:alert(1)", "data:text/plain,x", "shell:AppsFolder", "ms-settings:apps", "C:relative.md" }) Reject(() => LocalLinks.Resolve(source, uri), "link-protocol");
        foreach (string uri in new[] { @"\\server\share\file.md", "file://server/share/file.md", @"\\?\C:\file.md" }) Reject(() => LocalLinks.Resolve(source, uri), "link-network-unavailable");
        Reject(() => LocalLinks.Resolve(source, "bad%0A.md"), "link-invalid"); Reject(() => LocalLinks.Resolve(source, "bad%ZZ.md"), "link-encoding"); Reject(() => LocalLinks.Resolve(source, "CON.md"), "link-invalid");
        foreach (string extension in new[] { ".md", ".txt", ".docx", ".xlsx", ".pptx", ".csv", ".png", ".wav", ".zip", ".unknown-data" }) {
            string file = Path.Combine(root, "sample" + extension); File.WriteAllText(file, "synthetic data"); string href = new Uri(file).AbsoluteUri;
            Equal(links.Inspect(source, href).kind, "file"); Equal(links.Dispatch(source, href, "default", IntPtr.Zero), "handed-off");
        }
        Equal(links.Inspect(source, new Uri(root + "\\").AbsoluteUri).kind, "folder");
        int before = shell.opened;
        foreach (string extension in new[] { ".exe", ".lnk", ".url", ".ps1", ".cmd", ".js", ".msi", ".jar", ".application", ".scf" }) {
            string file = Path.Combine(root, "refuse" + extension); File.WriteAllText(file, "Never execute this test sample.");
            Equal(links.Inspect(source, new Uri(file).AbsoluteUri).kind, "blocked"); Reject(() => links.Dispatch(source, new Uri(file).AbsoluteUri, "default", IntPtr.Zero), "link-executable-blocked"); Reject(() => links.Dispatch(source, new Uri(file).AbsoluteUri, "choose", IntPtr.Zero), "link-executable-blocked");
        }
        string renamed = Path.Combine(root, "renamed.bin"); var header = new byte[132]; header[0] = 77; header[1] = 90; header[60] = 64; header[64] = 80; header[65] = 69; File.WriteAllBytes(renamed, header);
        Reject(() => links.Dispatch(source, new Uri(renamed).AbsoluteUri, "default", IntPtr.Zero), "link-executable-blocked"); Equal(shell.opened, before); Equal(shell.chosen, 0);
        string data = new Uri(spaced).AbsoluteUri; shell.app = null;
        Reject(() => links.Dispatch(source, data, "default", IntPtr.Zero), "link-no-association"); Equal(links.Dispatch(source, data, "choose", IntPtr.Zero), "cancelled"); Equal(shell.opened, before);
        shell.app = "Malo.exe"; Reject(() => links.Dispatch(source, data, "default", IntPtr.Zero), "link-default-is-malo");
        Equal(links.Inspect(source, "missing.md").kind, "missing"); Equal(links.Inspect(source, "missing.md").parentExists, true);
        Equal(links.Inspect(source, "missing-parent/missing.md").parentExists, false); Reject(() => links.Dispatch(source, "missing-parent/missing.md", "reveal", IntPtr.Zero), "link-parent-unavailable");
        shell.app = "Reader.exe"; shell.failure = "access-denied"; Reject(() => links.Dispatch(source, data, "default", IntPtr.Zero), "access-denied");
        shell.failure = "link-launch-failed"; Reject(() => links.Dispatch(source, data, "default", IntPtr.Zero), "link-launch-failed"); Equal(shell.chosen, 1); Equal(shell.opened, before); shell.failure = null;
        Equal(LocalLinks.Resolve(source, LocalLinks.Reference(source, spaced, false)).path, spaced);
        Equal(LocalLinks.Reference(source, spaced, false).Contains(" "), false);
        string parentheses = Path.Combine(root, "clip).pptx"); Equal(LocalLinks.Reference(source, parentheses, false).Contains(")"), false);
        Equal(LocalLinks.Resolve(source, LocalLinks.Reference(source, parentheses, false)).path, parentheses);
        string textMZ = Path.Combine(root, "valid-mz.txt"); File.WriteAllText(textMZ, "MZ is ordinary text, not an executable header."); Equal(links.Inspect(source, new Uri(textMZ).AbsoluteUri).kind, "file");
        Equal(LocalLinks.Resolve(null, LocalLinks.Reference(null, spaced, true)).path, spaced);
        Equal(File.ReadAllText(source), "# unchanged source");
        Console.WriteLine("Local links: path/category/default/chooser cancellation/source preservation passed. Dispatches used a recording shell; no refused sample or external application was started."); return 0;
    }
}
