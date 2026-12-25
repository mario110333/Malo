using System;
using System.IO;
using System.Text;
using System.Threading;

internal static class OriginalFilesTests
{
    private static int checks;
    private static void Check(bool value, string label) { if (!value) throw new Exception(label); checks++; Console.WriteLine("PASS: " + label); }
    private static void Reject(string code, Action action) {
        try { action(); } catch (DocumentFileError error) { Check(error.Code == code, "reject " + code); return; }
        throw new Exception("Expected " + code);
    }
    // A real file stream cancels immediately after its first completed read.
    // This deterministically covers cancellation during IO, independent of CPU speed.
    private sealed class CancelAfterRead : Stream {
        private readonly Stream source; private readonly CancellationTokenSource cancellation;
        internal int Reads;
        internal CancelAfterRead(Stream source, CancellationTokenSource cancellation) { this.source = source; this.cancellation = cancellation; }
        public override int Read(byte[] buffer, int offset, int count) { int read = source.Read(buffer, offset, count); Reads++; cancellation.Cancel(); return read; }
        public override bool CanRead { get { return source.CanRead; } }
        public override bool CanSeek { get { return source.CanSeek; } }
        public override bool CanWrite { get { return false; } }
        public override long Length { get { return source.Length; } }
        public override long Position { get { return source.Position; } set { source.Position = value; } }
        public override long Seek(long offset, SeekOrigin origin) { return source.Seek(offset, origin); }
        public override void Flush() { }
        public override void SetLength(long value) { throw new NotSupportedException(); }
        public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
    }
    public static int Main(string[] args) {
        try {
            string root = args[0]; Directory.CreateDirectory(root);
            var fixtures = new[] {
                Tuple.Create("source.pdf", Encoding.ASCII.GetBytes("%PDF-1.7\nsource\n%%EOF"), "application/pdf"),
                Tuple.Create("source.png", Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1kAAAAASUVORK5CYII="), "image/png"),
                Tuple.Create("source.jpeg", new byte[] { 255, 216, 255, 224, 1, 2, 255, 217 }, "image/jpeg"),
                Tuple.Create("source.webp", Encoding.ASCII.GetBytes("RIFF1234WEBPdata"), "image/webp")
            };
            foreach (var fixture in fixtures) {
                string path = Path.Combine(root, fixture.Item1); File.WriteAllBytes(path, fixture.Item2);
                string hash = DocumentFiles.Version(fixture.Item2);
                OriginalFile result = OriginalFiles.Read(path, hash);
                OriginalFileStat stat = OriginalFiles.Stat(path);
                Check(result.name == fixture.Item1 && result.filePath == path && result.mediaType == fixture.Item3, fixture.Item3 + " identity and signature");
                Check(result.byteVersion == hash && stat.byteVersion == hash && result.byteLength == fixture.Item2.Length && stat.byteLength == fixture.Item2.Length && stat.exists, fixture.Item3 + " full SHA256 and true size");
                Check(Convert.FromBase64String(result.base64).Length == fixture.Item2.Length && DocumentFiles.Version(Convert.FromBase64String(result.base64)) == hash && DocumentFiles.Version(File.ReadAllBytes(path)) == hash, fixture.Item3 + " exact transport bytes and original unchanged");
            }
            string pdf = Path.Combine(root, "source.pdf"); string first = OriginalFiles.Stat(pdf).byteVersion;
            File.WriteAllText(pdf, "%PDF-1.7\nexternal new version\n%%EOF", new UTF8Encoding(false));
            OriginalFileStat changed = OriginalFiles.Stat(pdf);
            Check(changed.byteVersion != first && changed.byteVersion == DocumentFiles.Version(File.ReadAllBytes(pdf)), "external change detected from real bytes");
            Reject("changed", () => OriginalFiles.Read(pdf, first));
            Check(File.ReadAllText(pdf).Contains("external new version"), "expected-version rejection preserves new external bytes");
            Reject("invalid-request", () => OriginalFiles.Read(pdf, first.ToUpperInvariant()));
            File.Delete(pdf);
            OriginalFileStat absent = OriginalFiles.Stat(pdf);
            Check(!absent.exists && absent.byteVersion == null && absent.byteLength == null && absent.filePath == pdf, "deleted original returns explicit nulls without recreation");
            bool missing = false; try { OriginalFiles.Read(pdf); } catch (FileNotFoundException) { missing = true; }
            Check(missing && !File.Exists(pdf), "missing read does not recreate original");
            string missingParent = Path.Combine(root, "not-created", "source.pdf");
            Check(!OriginalFiles.Stat(missingParent).exists && !Directory.Exists(Path.GetDirectoryName(missingParent)), "missing directory remains untouched");
            string empty = Path.Combine(root, "empty.pdf"); File.WriteAllBytes(empty, new byte[0]);
            Check(OriginalFiles.Stat(empty).byteVersion == DocumentFiles.Version(new byte[0]) && OriginalFiles.Stat(empty).byteLength == 0, "empty stat reports true byte identity");
            Reject("invalid-original", () => OriginalFiles.Read(empty));
            string invalid = Path.Combine(root, "invalid.pdf"); File.WriteAllText(invalid, "not a PDF");
            Reject("invalid-original", () => OriginalFiles.Read(invalid));
            Check(File.ReadAllText(invalid) == "not a PDF", "invalid signature retained");
            string mismatch = Path.Combine(root, "wrong.png"); File.WriteAllText(mismatch, "%PDF-1.7\n");
            Reject("invalid-original", () => OriginalFiles.Read(mismatch));
            string huge = Path.Combine(root, "huge.pdf");
            using (FileStream stream = File.Create(huge)) { byte[] header = Encoding.ASCII.GetBytes("%PDF-"); stream.Write(header, 0, header.Length); stream.SetLength(OriginalFiles.MaxBytes + 1L); }
            Reject("original-too-large", () => OriginalFiles.Read(huge));
            Check(new FileInfo(huge).Length == OriginalFiles.MaxBytes + 1L && OriginalFiles.Stat(huge).byteLength == OriginalFiles.MaxBytes + 1L, "oversized original is preserved and stat reports real size");
            Reject("unsupported-format", () => OriginalFiles.Read(Path.Combine(root, "source.gif")));
            foreach (string path in new[] { "relative.pdf", "C:relative.pdf", "\\relative.pdf", @"\\?\C:\source.pdf", Path.Combine(root, "source.pdf") + ":stream" })
                Reject("invalid-path", () => OriginalFiles.FullPath(path));
            string multiple = Path.Combine(root, "multi.pdf"); byte[] multi = new byte[200000]; Encoding.ASCII.GetBytes("%PDF-").CopyTo(multi, 0); File.WriteAllBytes(multiple, multi);
            using (var cancellation = new CancellationTokenSource())
            using (FileStream file = File.OpenRead(multiple))
            using (var stream = new CancelAfterRead(file, cancellation)) {
                string ignored; bool stopped = false;
                try { OriginalFiles.ReadBytes(stream, cancellation.Token, out ignored); } catch (OperationCanceledException) { stopped = true; }
                Check(stopped && stream.Reads == 1 && stream.Position < stream.Length, "cancellation after real first IO stops remaining chunks");
            }
            using (var cancellation = new CancellationTokenSource()) {
                cancellation.Cancel(); bool readStopped = false, statStopped = false;
                try { OriginalFiles.Read(multiple, null, cancellation.Token); } catch (OperationCanceledException) { readStopped = true; }
                try { OriginalFiles.Stat(multiple, cancellation.Token); } catch (OperationCanceledException) { statStopped = true; }
                Check(readStopped && statStopped, "pre-cancelled read and stat stop before file access");
            }
            Check(DocumentFiles.Version(File.ReadAllBytes(multiple)) == DocumentFiles.Version(multi), "cancelled operation preserves original bytes");
            Check(Directory.GetFiles(root, "*.tmp").Length == 0 && Directory.GetFiles(root, "*.moonreader-backup").Length == 0, "read-only service creates no temporary or recovery files");
            Console.WriteLine("ALL PASS: " + checks + " original service checks"); return 0;
        } catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }
}
