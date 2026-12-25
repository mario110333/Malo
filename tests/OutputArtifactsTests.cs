using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

internal static class OutputArtifactsTests
{
    private static string root;
    private static byte[] valid;
    private static readonly List<object> results = new List<object>();
    private static int failures;
    private static string filter;
    private const string Types = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Default Extension=\"bin\" ContentType=\"application/octet-stream\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>";
    private const string Rels = "<?xml version=\"1.0\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>";
    private const string Document = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:r><w:t>字节传输样板 — byte transport</w:t></w:r></w:p><w:sectPr/></w:body></w:document>";

    internal static int Main(string[] args)
    {
        root = Path.GetFullPath(args[0]); filter = args.Length > 1 ? args[1] : null;
        Directory.CreateDirectory(root);
        byte[] payload = new byte[700123]; new Random(4319).NextBytes(payload);
        valid = Package(Types, Rels, Document, "custom/transport.bin", payload, false);
        File.WriteAllBytes(Path.Combine(root, "standard-minimal-opc-binary.docx"), valid);
        File.WriteAllText(Path.Combine(root, "fixture-origin.txt"), "Locally constructed standard-minimal transitional OPC/DOCX transport fixture. Includes deterministic opaque non-text bytes in an unreferenced OPC part. No Word/WPS product-quality or layout claim. Random seed 4319; payload 700123 bytes.", Encoding.UTF8);
        Run("binary-roundtrip-and-idempotent-identities", Roundtrip);
        Run("csv-exact-utf8-bytes-and-invalid-encoding", CsvBytes);
        Run("epub-produced-containers-retain-exact-bytes", EpubRoundtrip);
        Run("epub-mimetype-rootfiles-opf-and-unsafe-zip-rejected", InvalidEpub);
        Run("epub-duplicate-rootfile-is-rejected", DuplicateEpubRootfile);
        Run("sequential-replay-conflict-and-gap", ChunkRules);
        Run("canonical-base64-and-boundaries", Base64Rules);
        Run("seal-rejects-length-hash-and-fake-docx", InvalidSeal);
        Run("opc-structure-content-type-and-root-relationship", OpcRules);
        Run("zip-path-duplicate-entry-and-xml-entities", MaliciousParts);
        Run("zip-expansion-entry-and-xml-budgets", ZipBudgets);
        Run("zip-integrity-crc-and-local-name", ZipIntegrity);
        Run("epoch-cancel-and-task-context-tombstones", Epochs);
        Run("lease-preserves-bytes-after-cancel-epoch-release", LeaseLifetimes);
        Run("dispose-waits-for-active-lease", DisposeLease);
        Run("capacity-counts-pinned-resources-and-retains-artifacts", Capacity);
        Run("bounded-cancel-and-failure-task-registry", RegistryCapacity);
        Run("threaded-begin-and-seal-have-one-identity", Threads);
        Run("readonly-sealed-handle-prevents-file-mutation", ImmutableFile);
        Run("cleanup-failure-is-reported-and-retryable", CleanupFailure);
        Run("cleanup-never-removes-unowned-sentinels", Sentinels);
        Run("session-directory-is-exclusive-and-paths-are-native", DirectoryRules);
        Run("directory-junctions-are-rejected-with-sentinels-intact", DirectoryJunctions);
        File.WriteAllText(Path.Combine(root, "results.json"), new JavaScriptSerializer().Serialize(new { failed = failures, cases = results }), Encoding.UTF8);
        Console.WriteLine("RESULT " + (results.Count - failures) + " passed, " + failures + " failed; " + root);
        return failures == 0 ? 0 : 1;
    }
    private static void Run(string name, Action test)
    {
        if (filter != null && name.IndexOf(filter, StringComparison.OrdinalIgnoreCase) < 0) return;
        DateTime start = DateTime.UtcNow;
        try { test(); results.Add(new { name = name, passed = true, detail = "real filesystem assertions passed", elapsedMs = (DateTime.UtcNow - start).TotalMilliseconds }); Console.WriteLine("PASS " + name); }
        catch (Exception ex) { failures++; results.Add(new { name = name, passed = false, detail = ex.ToString(), elapsedMs = (DateTime.UtcNow - start).TotalMilliseconds }); Console.WriteLine("FAIL " + name + ": " + ex); }
    }
    private static void Assert(bool condition, string message) { if (!condition) throw new Exception(message); }
    private static string Hash(byte[] data) { using (SHA256 sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(data)).Replace("-", "").ToLowerInvariant(); }
    private static string Area(string name) { string path = Path.Combine(root, name); Directory.CreateDirectory(path); return path; }
    private static OutputArtifactStore Store(string name) { return new OutputArtifactStore(Area(name), "test-session"); }
    private static OutputUploadSpec Spec(string task, byte[] data, int epoch = 0, string format = "docx")
    { return new OutputUploadSpec { taskId = task, epoch = epoch, snapshotKey = "snapshot-" + epoch, documentId = "doc-left", side = "left", format = format, byteLength = data.Length, byteVersion = Hash(data) }; }
    private static void Expect(string code, Action action)
    {
        try { action(); } catch (DocumentFileError ex) {
            Assert(ex.Code == code, "Expected " + code + ", received " + ex.Code + ": " + ex.Message);
            Assert(ex.OutputOutcome == null, "Staging errors must not invent a destination outcome."); return;
        }
        throw new Exception("Expected " + code + " but operation succeeded.");
    }
    private static void UploadAll(OutputArtifactStore store, string token, byte[] bytes)
    {
        for (int offset = 0; offset < bytes.Length; offset += OutputArtifactStore.MaxChunkBytes) {
            int length = Math.Min(OutputArtifactStore.MaxChunkBytes, bytes.Length - offset);
            Assert(store.Write(token, offset, Convert.ToBase64String(bytes, offset, length)) == offset + length, "Incorrect acknowledged offset.");
        }
    }
    private static OutputArtifactInfo Artifact(OutputArtifactStore store, string task, int epoch = 0)
    { OutputUploadInfo upload = store.Begin(Spec(task, valid, epoch)); UploadAll(store, upload.uploadToken, valid); return store.Seal(upload.uploadToken); }
    private static void EqualFile(string path, byte[] expected) { Assert(Hash(File.ReadAllBytes(path)) == Hash(expected), "Actual file bytes changed: " + path); }
    private static void CsvBytes()
    {
        using (OutputArtifactStore store = Store("csv")) {
            byte[] body = Encoding.UTF8.GetBytes("\"字段\",\"值\"\r\n\"跨行\",\"第一行\n第二行\"\r\n\"引号\",\"a\"\"b\"\r\n" + new string('x', 65533) + "中😀\r\n");
            for (int bom = 0; bom < 2; bom++) {
                byte[] csv = new byte[body.Length + bom * 3];
                if (bom != 0) { csv[0] = 239; csv[1] = 187; csv[2] = 191; }
                Array.Copy(body, 0, csv, bom * 3, body.Length);
                OutputUploadInfo upload = store.Begin(Spec("csv" + bom, csv, 0, "csv"));
                UploadAll(store, upload.uploadToken, csv);
                OutputArtifactInfo artifact = store.Seal(upload.uploadToken);
                Assert(artifact.format == "csv" && artifact.byteVersion == Hash(csv), "CSV format or fixed digest was lost.");
                using (OutputArtifactLease lease = store.Acquire(artifact.artifactId, "snapshot-0")) EqualFile(lease.FilePath, csv);
                store.Release(artifact.artifactId);
            }
            int id = 0;
            foreach (byte[] bad in new[] { new byte[] { 0xff, 0xfe, 65, 0 }, new byte[] { 0xc0, 0xaf }, new byte[] { 0xe4, 0xb8 }, new byte[] { 65, 0, 66 }, new byte[] { 0xed, 0xa0, 0x80 } }) {
                OutputUploadSpec spec = Spec("bad-csv" + id++, bad, 0, "csv");
                OutputUploadInfo upload = store.Begin(spec); UploadAll(store, upload.uploadToken, bad);
                Expect("output-invalid-csv", delegate { store.Seal(upload.uploadToken); });
                Expect("output-stale-epoch", delegate { store.Begin(spec); });
            }
            Assert(Directory.GetFiles(Path.Combine(Area("csv"), "OutputArtifacts", "test-session"), "*.upload").Length == 0, "Invalid CSV or released bytes were retained.");
        }
    }
    private const string Container = "<container version=\"1.0\" xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\"><rootfiles><rootfile full-path=\"EPUB/package.opf\" media-type=\"application/oebps-package+xml\"/></rootfiles></container>";
    private const string Opf = "<package xmlns=\"http://www.idpf.org/2007/opf\" version=\"3.0\" unique-identifier=\"book\"><metadata xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:identifier id=\"book\">fixture</dc:identifier><dc:title>Native EPUB</dc:title><dc:language>zh</dc:language></metadata><manifest><item id=\"chapter\" href=\"Text/chapter.xhtml\" media-type=\"application/xhtml+xml\"/></manifest><spine><itemref idref=\"chapter\"/></spine></package>";
    private static byte[] Epub(string mime = "application/epub+zip", string container = Container, string opf = Opf, string extraName = null, byte[] extra = null, bool mimeFirst = true, bool compressMime = false)
    {
        using (MemoryStream memory = new MemoryStream()) {
            // Framework's NoCompression writer still emits a Deflate entry.
            // Retain the independently generated JSZip stored mimetype, then
            // replace the other parts to construct each boundary fixture.
            byte[] original = File.ReadAllBytes(Path.Combine(Environment.CurrentDirectory, "output", "2026-11-13-epub-output", "literal.epub"));
            memory.Write(original, 0, original.Length); memory.Position = 0;
            using (ZipArchive zip = new ZipArchive(memory, ZipArchiveMode.Update, true)) {
                bool keepMime = mimeFirst && !compressMime && mime == "application/epub+zip";
                foreach (ZipArchiveEntry entry in new List<ZipArchiveEntry>(zip.Entries)) if (!keepMime || entry.FullName != "mimetype") entry.Delete();
                if (mimeFirst && !keepMime) Add(zip, "mimetype", Encoding.ASCII.GetBytes(mime), compressMime);
                Add(zip, "META-INF/container.xml", Encoding.UTF8.GetBytes(container), true);
                if (!mimeFirst) Add(zip, "mimetype", Encoding.ASCII.GetBytes(mime), compressMime);
                Add(zip, "EPUB/package.opf", Encoding.UTF8.GetBytes(opf), true);
                Add(zip, "EPUB/Text/chapter.xhtml", Encoding.UTF8.GetBytes("<html xmlns=\"http://www.w3.org/1999/xhtml\"><head><title>Native EPUB</title></head><body><p>保留原字节</p></body></html>"), true);
                if (extraName != null) Add(zip, extraName, extra, true);
            }
            return memory.ToArray();
        }
    }
    private static void EpubRoundtrip()
    {
        using (OutputArtifactStore store = Store("epub-roundtrip")) {
            var inputs = new List<byte[]> { Epub(), Epub(opf: Opf.Replace("Text/chapter.xhtml", "Text/../Text/chapter.xhtml")) };
            foreach (string name in new[] { "literal.epub", "chapter.epub" }) inputs.Add(File.ReadAllBytes(Path.Combine(Environment.CurrentDirectory, "output", "2026-11-13-epub-output", name)));
            int id = 0;
            foreach (byte[] data in inputs) {
                OutputUploadInfo upload = store.Begin(Spec("epub" + id++, data, 0, "epub")); UploadAll(store, upload.uploadToken, data);
                OutputArtifactInfo artifact = store.Seal(upload.uploadToken);
                Assert(artifact.format == "epub" && artifact.byteVersion == Hash(data), "EPUB artifact lost its fixed format or digest.");
                using (OutputArtifactLease lease = store.Acquire(artifact.artifactId, "snapshot-0")) EqualFile(lease.FilePath, data);
                store.Release(artifact.artifactId);
            }
        }
    }
    private static void InvalidEpub()
    {
        using (OutputArtifactStore store = Store("invalid-epub")) {
            var inputs = new List<byte[]> { Epub(mime: "application/zip"), Epub(mime: "application/epub+zip\n"), Epub(mimeFirst: false), Epub(compressMime: true), Epub(container: Container.Replace("EPUB/package.opf", "../outside.opf")), Epub(container: Container.Replace("package.opf", "missing.opf")), Epub(container: Container.Replace("application/oebps-package+xml", "text/xml")), Epub(opf: Opf.Replace("<package ", "<fake ").Replace("</package>", "</fake>")), Epub(opf: Opf.Replace("idref=\"chapter\"", "idref=\"missing\"")), Epub(opf: Opf.Replace("Text/chapter.xhtml", "../../outside.xhtml")), Epub(extraName: "../outside.bin", extra: new byte[] { 1 }), Epub(extraName: "EPUB/Text/chapter.xhtml", extra: new byte[] { 1 }), Epub(opf: "<!DOCTYPE package [<!ENTITY x SYSTEM \"file:///never-read\">]>" + Opf), Epub(extraName: "META-INF/encryption.xml", extra: Encoding.UTF8.GetBytes("<encryption/>")) };
            byte[] corrupt = Epub(); corrupt[30] ^= 1; inputs.Add(corrupt);
            corrupt = Epub(); int central = Signature(corrupt, 0x02014b50); corrupt[central + 16] ^= 1; inputs.Add(corrupt);
            int id = 0;
            foreach (byte[] data in inputs) {
                OutputUploadSpec spec = Spec("epub" + id++, data, 0, "epub");
                OutputUploadInfo upload = store.Begin(spec); UploadAll(store, upload.uploadToken, data);
                Expect("output-invalid-epub", delegate { store.Seal(upload.uploadToken); });
                Expect("output-stale-epoch", delegate { store.Begin(spec); });
            }
            byte[] bomb = Epub(extraName: "EPUB/bomb.bin", extra: new byte[32 * 1024 * 1024 + 1]);
            OutputUploadInfo b = store.Begin(Spec("bomb", bomb, 0, "epub")); UploadAll(store, b.uploadToken, bomb);
            Expect("output-epub-budget", delegate { store.Seal(b.uploadToken); });
        }
    }
    private static void DuplicateEpubRootfile()
    {
        string duplicate = Container.Replace("</rootfiles>", "<rootfile full-path=\"EPUB/package.opf\" media-type=\"application/oebps-package+xml\"/></rootfiles>");
        byte[] data = Epub(container: duplicate);
        using (OutputArtifactStore store = Store("epub-duplicate")) {
            OutputUploadSpec spec = Spec("duplicate", data, 0, "epub");
            OutputUploadInfo upload = store.Begin(spec); UploadAll(store, upload.uploadToken, data);
            Expect("output-invalid-epub", delegate { store.Seal(upload.uploadToken); });
            Expect("output-stale-epoch", delegate { store.Begin(spec); });
        }
    }
    private static void Roundtrip()
    {
        string area = Area("roundtrip");
        using (OutputArtifactStore store = new OutputArtifactStore(area, "one")) {
            OutputUploadSpec spec = Spec("task", valid); OutputUploadInfo begin = store.Begin(spec);
            spec.byteLength = 1; begin.context.byteVersion = "mutated";
            Assert(store.Begin(Spec("task", valid)).uploadToken == begin.uploadToken, "Begin retransmission allocated a new upload.");
            UploadAll(store, begin.uploadToken, valid); Assert(store.Begin(Spec("task", valid)).nextOffset == valid.Length, "Begin did not report staged offset.");
            OutputArtifactInfo sealedInfo = store.Seal(begin.uploadToken);
            string id = sealedInfo.artifactId; sealedInfo.context.snapshotKey = "mutated"; sealedInfo.byteVersion = "mutated";
            Assert(store.Seal(begin.uploadToken).artifactId == id, "Seal retransmission allocated a different artifact.");
            Assert(store.Seal(begin.uploadToken).byteVersion == Hash(valid), "Mutable DTO escaped into native registry.");
            using (OutputArtifactLease lease = store.Acquire(id, "snapshot-0")) {
                Assert(lease.Info.context.snapshotKey == "snapshot-0", "Incorrect context binding.");
                File.Copy(lease.FilePath, Path.Combine(area, "roundtrip-copy.docx")); EqualFile(lease.FilePath, valid);
            }
            EqualFile(Path.Combine(area, "roundtrip-copy.docx"), valid);
            Expect("output-sealed", delegate { store.Write(begin.uploadToken, 0, "AA=="); });
            Expect("output-context-conflict", delegate { store.Acquire(id, "other-snapshot"); });
        }
        Assert(!Directory.Exists(Path.Combine(area, "OutputArtifacts", "one")), "Normal dispose retained owned session files.");
    }
    private static void ChunkRules()
    {
        using (OutputArtifactStore store = Store("chunks")) {
            OutputUploadInfo u = store.Begin(Spec("task", valid)); string first = Convert.ToBase64String(valid, 0, 200);
            Assert(store.Write(u.uploadToken, 0, first) == 200, "First write failed.");
            Assert(store.Write(u.uploadToken, 0, first) == 200, "Replay appended bytes.");
            Assert(store.Write(u.uploadToken, 10, Convert.ToBase64String(valid, 10, 20)) == 200, "Exact acknowledged subrange replay failed.");
            Expect("output-offset", delegate { store.Write(u.uploadToken, 201, "AA=="); });
            Expect("output-offset", delegate { store.Write(u.uploadToken, 199, "AAA="); });
            byte[] changed = new byte[200]; Array.Copy(valid, changed, 200); changed[17] ^= 128;
            Expect("output-chunk-conflict", delegate { store.Write(u.uploadToken, 0, Convert.ToBase64String(changed)); });
            Expect("output-stale-epoch", delegate { store.Begin(Spec("task", valid)); });
            Expect("output-upload-unavailable", delegate { store.Seal(u.uploadToken); });
            Assert(Directory.GetFiles(Path.Combine(Area("chunks"), "OutputArtifacts", "test-session"), "*.upload").Length == 0, "Conflicted bytes were not cleaned.");
        }
    }
    private static void Base64Rules()
    {
        using (OutputArtifactStore store = Store("base64")) {
            OutputUploadInfo u = store.Begin(Spec("task", valid));
            foreach (string input in new string[] { "", "AA=", "AA==\r\n", "A===", "AB==", " A==", new string('A', ((OutputArtifactStore.MaxChunkBytes + 2) / 3) * 4 + 4) }) {
                string value = input; Expect("output-invalid-chunk", delegate { store.Write(u.uploadToken, 0, value); });
            }
            Expect("output-offset", delegate { store.Write(u.uploadToken, -1, "AA=="); });
            UploadAll(store, u.uploadToken, valid);
            Expect("output-length", delegate { store.Write(u.uploadToken, valid.Length, "AA=="); });
            Assert(store.Seal(u.uploadToken).byteLength == valid.Length, "Malformed request corrupted valid upload.");
            OutputUploadSpec bad = Spec("bad", valid); bad.byteLength = OutputArtifactStore.MaxArtifactBytes + 1L;
            Expect("output-length", delegate { store.Begin(bad); }); bad = Spec("bad", valid); bad.byteVersion = bad.byteVersion.ToUpperInvariant();
            Expect("output-invalid-context", delegate { store.Begin(bad); }); bad = Spec("bad", valid); bad.epoch = -1;
            Expect("output-invalid-context", delegate { store.Begin(bad); }); bad = Spec("bad", valid); bad.side = new string('x', 129);
            Expect("output-invalid-context", delegate { store.Begin(bad); }); bad = Spec("bad", valid); bad.format = "pdf";
            Expect("output-unsupported-format", delegate { store.Begin(bad); });
        }
    }
    private static void InvalidSeal()
    {
        using (OutputArtifactStore store = Store("invalid-seal")) {
            OutputUploadInfo u = store.Begin(Spec("short", valid)); store.Write(u.uploadToken, 0, "AA==");
            Expect("output-length", delegate { store.Seal(u.uploadToken); });
            OutputUploadSpec spec = Spec("hash", valid); spec.byteVersion = new string('0', 64); u = store.Begin(spec); UploadAll(store, u.uploadToken, valid);
            Expect("output-hash", delegate { store.Seal(u.uploadToken); });
            byte[] fake = new byte[] { 80, 75, 3, 4, 0, 255, 128 }; RejectPackage(store, "fake", fake, "output-invalid-docx");
            Assert(Directory.GetFiles(Path.Combine(Area("invalid-seal"), "OutputArtifacts", "test-session"), "*.upload").Length == 0, "Failed seals retained unpinned bytes.");
        }
    }
    private static void RejectPackage(OutputArtifactStore store, string task, byte[] bytes, string code)
    {
        OutputUploadInfo upload = store.Begin(Spec(task, bytes)); UploadAll(store, upload.uploadToken, bytes);
        Expect(code, delegate { store.Seal(upload.uploadToken); });
        Expect("output-stale-epoch", delegate { store.Begin(Spec(task, bytes)); });
    }
    private static void OpcRules()
    {
        using (OutputArtifactStore store = Store("opc")) {
            RejectPackage(store, "type", Package(Types.Replace("document.main+xml", "template.main+xml"), Rels, Document, null, null, false), "output-invalid-docx");
            RejectPackage(store, "macro", Package(Types.Replace("wordprocessingml.document.main+xml", "ms-word.document.macroEnabled.main+xml"), Rels, Document, null, null, false), "output-invalid-docx");
            RejectPackage(store, "rel", Package(Types, Rels.Replace("/officeDocument", "/image"), Document, null, null, false), "output-invalid-docx");
            RejectPackage(store, "external", Package(Types, Rels.Replace("Target=", "TargetMode=\"External\" Target="), Document, null, null, false), "output-invalid-docx");
            RejectPackage(store, "missing", Package(Types, Rels.Replace("word/document.xml", "word/missing.xml"), Document, null, null, false), "output-invalid-docx");
            RejectPackage(store, "word-root", Package(Types, Rels, Document.Replace("w:document", "w:settings"), null, null, false), "output-invalid-docx");
            RejectPackage(store, "missing-types", Package(null, Rels, Document, null, null, false), "output-invalid-docx");
        }
    }
    private static void MaliciousParts()
    {
        using (OutputArtifactStore store = Store("malicious")) {
            int i = 0;
            foreach (string path in new string[] { "../outside.bin", "word/../../outside.bin", "/absolute.bin", "word\\bad.bin", "word/%2e%2e/outside.bin", "C:/outside.bin", "word//bad.bin" }) {
                RejectPackage(store, "path" + i++, Package(Types, Rels, Document, path, new byte[] { 0, 255 }, false), "output-invalid-docx");
            }
            RejectPackage(store, "duplicate", Package(Types, Rels, Document, "word/document.xml", Encoding.UTF8.GetBytes(Document), false), "output-invalid-docx");
            RejectPackage(store, "case-duplicate", Package(Types, Rels, Document, "Word/Document.xml", Encoding.UTF8.GetBytes(Document), false), "output-invalid-docx");
            string secretPath = Path.Combine(Area("malicious"), "external-secret.txt"); File.WriteAllText(secretPath, "sentinel-never-consume", Encoding.UTF8);
            string dtd = "<!DOCTYPE document [<!ENTITY external SYSTEM \"" + new Uri(secretPath).AbsoluteUri + "\">]>";
            RejectPackage(store, "entity", Package(Types, Rels, Document.Replace("?><w:document", "?>" + dtd + "<w:document").Replace("字节传输样板", "&external;"), null, null, false), "output-invalid-docx");
            RejectPackage(store, "other-xml-entity", Package(Types, Rels, Document, "custom/entity.xml", Encoding.UTF8.GetBytes("<!DOCTYPE x [<!ENTITY external SYSTEM \"file:///never-read\">]><x>&external;</x>"), false), "output-invalid-docx");
            Assert(File.ReadAllText(secretPath) == "sentinel-never-consume", "External sentinel changed.");
        }
    }
    private static void ZipBudgets()
    {
        using (OutputArtifactStore store = Store("zip-budgets")) {
            RejectPackage(store, "bomb", Package(Types, Rels, Document, "custom/bomb.bin", new byte[32 * 1024 * 1024 + 1], true), "output-docx-budget");
            RejectPackage(store, "xml-budget", Package(Types, Rels, Document, "custom/huge.xml", Encoding.UTF8.GetBytes("<x>" + new string('x', 16 * 1024 * 1024) + "</x>"), true), "output-docx-budget");
            using (MemoryStream memory = new MemoryStream()) {
                using (ZipArchive zip = new ZipArchive(memory, ZipArchiveMode.Create, true)) {
                    Add(zip, "[Content_Types].xml", Encoding.UTF8.GetBytes(Types), false); Add(zip, "_rels/.rels", Encoding.UTF8.GetBytes(Rels), false); Add(zip, "word/document.xml", Encoding.UTF8.GetBytes(Document), false);
                    for (int i = 0; i < 1024; i++) Add(zip, "custom/" + i + ".bin", new byte[0], false);
                }
                RejectPackage(store, "entries", memory.ToArray(), "output-invalid-docx");
            }
            using (MemoryStream memory = new MemoryStream()) {
                using (ZipArchive zip = new ZipArchive(memory, ZipArchiveMode.Create, true)) {
                    Add(zip, "[Content_Types].xml", Encoding.UTF8.GetBytes(Types), false); Add(zip, "_rels/.rels", Encoding.UTF8.GetBytes(Rels), false); Add(zip, "word/document.xml", Encoding.UTF8.GetBytes(Document), false);
                    byte[] block = new byte[24 * 1024 * 1024]; for (int i = 0; i < 3; i++) Add(zip, "custom/bomb" + i + ".bin", block, true);
                }
                RejectPackage(store, "total", memory.ToArray(), "output-docx-budget");
            }
        }
    }
    private static void Epochs()
    {
        using (OutputArtifactStore store = Store("epochs")) {
            OutputUploadInfo first = store.Begin(Spec("task", valid));
            OutputUploadSpec bad = Spec("task", valid); bad.snapshotKey = "changed";
            Expect("output-context-conflict", delegate { store.Begin(bad); });
            bad = Spec("task", valid, 1); bad.documentId = "doc-right"; Expect("output-context-conflict", delegate { store.Begin(bad); });
            bad = Spec("task", valid, 1); bad.side = "right"; Expect("output-context-conflict", delegate { store.Begin(bad); });
            OutputUploadInfo second = store.Begin(Spec("task", valid, 1));
            Expect("output-upload-unavailable", delegate { store.Write(first.uploadToken, 0, "AA=="); });
            Expect("output-stale-epoch", delegate { store.Begin(Spec("task", valid)); });
            store.Cancel("task", 0); UploadAll(store, second.uploadToken, valid); OutputArtifactInfo artifact = store.Seal(second.uploadToken);
            store.Cancel("task", 1); Expect("output-stale-epoch", delegate { store.Begin(Spec("task", valid, 1)); });
            Expect("output-artifact-unavailable", delegate { store.Acquire(artifact.artifactId, "snapshot-1"); });
            store.Cancel("before-begin", 7); Expect("output-stale-epoch", delegate { store.Begin(Spec("before-begin", valid, 7)); });
            OutputUploadInfo next = store.Begin(Spec("before-begin", valid, 8)); Assert(next.uploadToken != first.uploadToken, "Upload identity reused.");
        }
    }
    private static void ZipIntegrity()
    {
        using (OutputArtifactStore store = Store("zip-integrity")) {
            byte[] clean = Package(Types, Rels, Document, null, null, false);
            byte[] bad = (byte[])clean.Clone(); int central = Signature(bad, 0x02014b50); bad[central + 16] ^= 1;
            RejectPackage(store, "crc", bad, "output-invalid-docx");
            bad = (byte[])clean.Clone(); bad[30] ^= 1; // first local header filename differs from central directory
            RejectPackage(store, "local-name", bad, "output-invalid-docx");
        }
    }
    private static int Signature(byte[] bytes, uint signature)
    {
        for (int i = 0; i < bytes.Length - 4; i++) if (BitConverter.ToUInt32(bytes, i) == signature) return i;
        throw new Exception("Fixture ZIP signature missing.");
    }
    private static void LeaseLifetimes()
    {
        foreach (string mode in new string[] { "cancel", "epoch", "release" }) {
            using (OutputArtifactStore store = Store("lease-" + mode)) {
                OutputArtifactInfo a = Artifact(store, "task"); OutputArtifactLease lease = store.Acquire(a.artifactId, "snapshot-0");
                string path = lease.FilePath;
                if (mode == "cancel") store.Cancel("task", 0);
                if (mode == "epoch") store.Begin(Spec("task", valid, 1));
                if (mode == "release") store.Release(a.artifactId);
                EqualFile(path, valid); Expect("output-artifact-unavailable", delegate { store.Acquire(a.artifactId, "snapshot-0"); });
                File.Copy(path, Path.Combine(Area("lease-" + mode), "accepted-commit-copy.docx"));
                lease.Dispose(); lease.Dispose(); Assert(!File.Exists(path), "Lease return did not delete revoked bytes.");
                EqualFile(Path.Combine(Area("lease-" + mode), "accepted-commit-copy.docx"), valid);
            }
        }
    }
    private static void DisposeLease()
    {
        string area = Area("dispose-lease"); OutputArtifactStore store = new OutputArtifactStore(area, "session");
        OutputArtifactInfo a = Artifact(store, "task"); OutputArtifactLease one = store.Acquire(a.artifactId, "snapshot-0"), two = store.Acquire(a.artifactId, "snapshot-0");
        store.Dispose(); EqualFile(one.FilePath, valid);
        Expect("output-closed", delegate { store.Begin(Spec("late", valid)); });
        Expect("output-closed", delegate { store.Acquire(a.artifactId, "snapshot-0"); });
        one.Dispose(); EqualFile(two.FilePath, valid); two.Dispose();
        Assert(!Directory.Exists(Path.Combine(area, "OutputArtifacts", "session")), "Lease return after dispose did not remove session."); store.Dispose();
    }
    private static void Capacity()
    {
        using (OutputArtifactStore store = Store("capacity")) {
            OutputArtifactInfo a = Artifact(store, "stable"); OutputArtifactLease lease = store.Acquire(a.artifactId, "snapshot-0");
            for (int i = 0; i < 3; i++) store.Begin(Spec("reserved-" + i, valid));
            Expect("output-capacity", delegate { store.Begin(Spec("too-many", valid)); }); EqualFile(lease.FilePath, valid);
            using (OutputArtifactLease stillValid = store.Acquire(a.artifactId, "snapshot-0")) EqualFile(stillValid.FilePath, valid);
            store.Release(a.artifactId);
            Expect("output-capacity", delegate { store.Begin(Spec("pinned-still-full", valid)); });
            lease.Dispose(); store.Begin(Spec("after-return", valid));
        }
        using (OutputArtifactStore store = Store("byte-capacity")) {
            OutputUploadSpec huge = Spec("huge1", valid); huge.byteLength = OutputArtifactStore.MaxArtifactBytes; store.Begin(huge);
            huge = Spec("huge2", valid); huge.byteLength = OutputArtifactStore.MaxArtifactBytes; store.Begin(huge);
            Expect("output-capacity", delegate { store.Begin(Spec("excess", valid)); });
            store.Cancel("huge1", 0); OutputArtifactInfo retained = Artifact(store, "valid");
            using (OutputArtifactLease lease = store.Acquire(retained.artifactId, "snapshot-0")) EqualFile(lease.FilePath, valid);
            Expect("output-stale-epoch", delegate { store.Begin(Spec("excess", valid)); });
        }
    }
    private static void RegistryCapacity()
    {
        using (OutputArtifactStore store = Store("registry")) {
            for (int i = 0; i < OutputArtifactStore.MaxTasks; i++) store.Cancel("cancel-" + i, 0);
            Expect("output-capacity", delegate { store.Cancel("overflow", 0); });
            Expect("output-capacity", delegate { store.Begin(Spec("overflow", valid)); });
            Expect("output-stale-epoch", delegate { store.Begin(Spec("cancel-0", valid)); });
            store.Begin(Spec("cancel-0", valid, 1));
        }
        using (OutputArtifactStore store = Store("failed-registry")) {
            byte[] fake = new byte[] { 80, 75, 0 };
            for (int i = 0; i < OutputArtifactStore.MaxTasks; i++) RejectPackage(store, "failed-" + i, fake, "output-invalid-docx");
            Expect("output-capacity", delegate { store.Begin(Spec("overflow", valid)); });
        }
    }
    private static void Threads()
    {
        using (OutputArtifactStore store = Store("threads")) {
            string[] tokens = new string[8]; Exception error = null; Thread[] workers = new Thread[8];
            for (int i = 0; i < workers.Length; i++) { int index = i; workers[i] = new Thread(delegate() { try { tokens[index] = store.Begin(Spec("task", valid)).uploadToken; } catch (Exception ex) { error = ex; } }); workers[i].Start(); }
            foreach (Thread t in workers) t.Join(); if (error != null) throw error;
            foreach (string token in tokens) Assert(token == tokens[0], "Concurrent Begin created more than one upload.");
            UploadAll(store, tokens[0], valid); string[] ids = new string[8];
            for (int i = 0; i < workers.Length; i++) { int index = i; workers[i] = new Thread(delegate() { try { ids[index] = store.Seal(tokens[0]).artifactId; } catch (Exception ex) { error = ex; } }); workers[i].Start(); }
            foreach (Thread t in workers) t.Join(); if (error != null) throw error;
            foreach (string id in ids) Assert(id == ids[0], "Concurrent Seal created more than one artifact.");
        }
    }
    private static void ImmutableFile()
    {
        using (OutputArtifactStore store = Store("immutable")) {
            OutputArtifactInfo a = Artifact(store, "task");
            using (OutputArtifactLease lease = store.Acquire(a.artifactId, "snapshot-0")) {
                bool denied = false;
                try { using (FileStream writer = new FileStream(lease.FilePath, FileMode.Open, FileAccess.Write, FileShare.ReadWrite)) writer.WriteByte(1); }
                catch (IOException) { denied = true; }
                Assert(denied, "Sealed handle allowed an external writer."); EqualFile(lease.FilePath, valid);
            }
        }
    }
    private static void CleanupFailure()
    {
        OutputArtifactStore store = Store("cleanup-failure"); OutputArtifactInfo a = Artifact(store, "task"); string path;
        using (OutputArtifactLease lease = store.Acquire(a.artifactId, "snapshot-0")) path = lease.FilePath;
        using (FileStream observer = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            Expect("output-cleanup-failed", delegate { store.Release(a.artifactId); });
            Assert(File.Exists(path), "Cleanup failure silently removed locked bytes.");
            Expect("output-stale-epoch", delegate { store.Begin(Spec("task", valid)); });
            OutputUploadSpec huge = Spec("reserved", valid); huge.byteLength = OutputArtifactStore.MaxArtifactBytes; store.Begin(huge);
            huge = Spec("would-exceed", valid); huge.byteLength = OutputArtifactStore.MaxArtifactBytes;
            Expect("output-capacity", delegate { store.Begin(huge); });
        }
        store.Release(a.artifactId); Assert(!File.Exists(path), "Cleanup could not be retried after reader released."); store.Dispose();
    }
    private static void Sentinels()
    {
        string area = Area("sentinels"), outside = Path.Combine(area, "user-target.docx"); File.WriteAllBytes(outside, valid);
        OutputArtifactStore store = new OutputArtifactStore(area, "session"); Artifact(store, "task");
        string session = Path.Combine(area, "OutputArtifacts", "session"), sentinel = Path.Combine(session, "not-created-by-store.txt"); File.WriteAllText(sentinel, "unowned", Encoding.UTF8);
        Expect("output-cleanup-failed", delegate { store.Dispose(); }); EqualFile(outside, valid);
        Assert(File.ReadAllText(sentinel) == "unowned", "Store deleted an unregistered file.");
        File.Delete(sentinel); store.Dispose(); Assert(!Directory.Exists(session), "Directory cleanup retry did not complete.");
    }
    private static void DirectoryRules()
    {
        string area = Area("directory");
        using (OutputArtifactStore store = new OutputArtifactStore(area, "session")) {
            Expect("output-session-exists", delegate { new OutputArtifactStore(area, "session"); });
            Expect("output-invalid-session", delegate { new OutputArtifactStore(area, "../escape"); });
        }
        string file = Path.Combine(area, "file-ancestor"); File.WriteAllText(file, "sentinel");
        Expect("output-unsafe-directory", delegate { new OutputArtifactStore(file, "session"); }); Assert(File.ReadAllText(file) == "sentinel", "File ancestor changed.");
    }
    private static void DirectoryJunctions()
    {
        string area = Area("junctions"), outside = Path.Combine(area, "outside"); Directory.CreateDirectory(outside);
        string sentinel = Path.Combine(outside, "external.txt"); File.WriteAllText(sentinel, "outside-sentinel");
        string link = Path.Combine(area, "linked-data"); Junction(link, outside);
        Assert((File.GetAttributes(link) & FileAttributes.ReparsePoint) != 0, "Real junction was not created.");
        Expect("output-unsafe-directory", delegate { new OutputArtifactStore(link, "session"); });
        Expect("output-unsafe-directory", delegate { new OutputArtifactStore(Path.Combine(link, "nested"), "session"); });
        string data = Path.Combine(area, "data"); Directory.CreateDirectory(data); Junction(Path.Combine(data, "OutputArtifacts"), outside);
        Expect("output-unsafe-directory", delegate { new OutputArtifactStore(data, "session"); });
        Assert(File.ReadAllText(sentinel) == "outside-sentinel", "Linked external sentinel changed.");
        File.WriteAllText(Path.Combine(area, "junction-evidence.txt"), "Created NTFS mount-point reparse directories through FSCTL_SET_REPARSE_POINT. All three constructor attempts rejected with output-unsafe-directory; outside sentinel intact. Links retained as evidence inside this unique test root.");
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DeviceIoControl(SafeFileHandle file, uint code, byte[] input, int inputSize, IntPtr output, int outputSize, out int returned, IntPtr overlapped);
    private static void Junction(string link, string target)
    {
        Directory.CreateDirectory(link); byte[] substitute = Encoding.Unicode.GetBytes("\\??\\" + Path.GetFullPath(target));
        byte[] print = Encoding.Unicode.GetBytes(Path.GetFullPath(target)); byte[] buffer = new byte[16 + substitute.Length + 2 + print.Length + 2];
        Array.Copy(BitConverter.GetBytes(0xa0000003u), 0, buffer, 0, 4); Array.Copy(BitConverter.GetBytes((ushort)(buffer.Length - 8)), 0, buffer, 4, 2);
        Array.Copy(BitConverter.GetBytes((ushort)substitute.Length), 0, buffer, 10, 2);
        Array.Copy(BitConverter.GetBytes((ushort)(substitute.Length + 2)), 0, buffer, 12, 2); Array.Copy(BitConverter.GetBytes((ushort)print.Length), 0, buffer, 14, 2);
        Array.Copy(substitute, 0, buffer, 16, substitute.Length); Array.Copy(print, 0, buffer, 18 + substitute.Length, print.Length);
        using (SafeFileHandle handle = CreateFile(link, 0x40000000, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero)) {
            if (handle.IsInvalid) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            int returned; if (!DeviceIoControl(handle, 0x000900a4, buffer, buffer.Length, IntPtr.Zero, 0, out returned, IntPtr.Zero)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        }
    }
    private static byte[] Package(string types, string rels, string document, string extraPath, byte[] extra, bool compress)
    {
        using (MemoryStream memory = new MemoryStream()) {
            using (ZipArchive zip = new ZipArchive(memory, ZipArchiveMode.Create, true)) {
                if (types != null) Add(zip, "[Content_Types].xml", Encoding.UTF8.GetBytes(types), compress);
                if (rels != null) Add(zip, "_rels/.rels", Encoding.UTF8.GetBytes(rels), compress);
                if (document != null) Add(zip, "word/document.xml", Encoding.UTF8.GetBytes(document), compress);
                if (extraPath != null) Add(zip, extraPath, extra, compress);
            }
            return memory.ToArray();
        }
    }
    private static void Add(ZipArchive zip, string name, byte[] data, bool compress)
    {
        ZipArchiveEntry entry = zip.CreateEntry(name, compress ? CompressionLevel.Optimal : CompressionLevel.NoCompression);
        using (Stream stream = entry.Open()) stream.Write(data, 0, data.Length);
    }
}
