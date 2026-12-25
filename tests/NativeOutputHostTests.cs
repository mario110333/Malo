using System;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Linq;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal static class NativeOutputHostTests
{
    static string root, selectedGroup; static byte[] bytes; static int serial, groups;
    private sealed class Lease : IDisposable { public void Dispose() {} }
    static JavaScriptSerializer Json { get { return new JavaScriptSerializer { MaxJsonLength = 600000 }; } }
    static void Check(bool condition, string message) { if (!condition) throw new Exception(message); }
    static Dictionary<string, object> Object(object value) { return (Dictionary<string, object>)value; }
    static string Hash(byte[] value) { return DocumentFiles.Version(value); }
    static async Task<Dictionary<string, object>> Send(NativeOutputHost host, string operation, object fields = null, string session = null)
    {
        var request = new Dictionary<string, object> { { "protocol", 1 }, { "requestId", "r" + Interlocked.Increment(ref serial) }, { "operation", operation } };
        if (operation != "capabilities") request.Add("hostSessionId", session ?? host.SessionId);
        if (fields != null) foreach (var pair in Json.Deserialize<Dictionary<string, object>>(Json.Serialize(fields))) request.Add(pair.Key, pair.Value);
        return Json.Deserialize<Dictionary<string, object>>(Json.Serialize(await host.Handle(Json.Serialize(request))));
    }
    static Dictionary<string, object> Result(Dictionary<string, object> reply)
    { Check((bool)reply["ok"], "Unexpected protocol error: " + Json.Serialize(reply)); return Object(reply["result"]); }
    static void Reject(Dictionary<string, object> reply, string code)
    { Check(!(bool)reply["ok"] && (string)Object(reply["error"])["code"] == code, "Expected " + code + ": " + Json.Serialize(reply)); }
    static async Task<string> Upload(NativeOutputHost host, string task = "task", int epoch = 0, byte[] data = null, string format = "docx")
    {
        byte[] payload = data ?? bytes;
        var spec = new { taskId = task, epoch = epoch, snapshotKey = "snapshot", documentId = "human", side = "left", format = format, byteLength = payload.Length, byteVersion = Hash(payload) };
        var upload = Result(await Send(host, "begin", new { context = spec })); string token = (string)upload["uploadToken"];
        for (int offset = 0; offset < payload.Length; offset += OutputArtifactStore.MaxChunkBytes) {
            int count = Math.Min(OutputArtifactStore.MaxChunkBytes, payload.Length - offset);
            var written = Result(await Send(host, "write", new { uploadToken = token, offset = offset, base64 = Convert.ToBase64String(payload, offset, count) }));
            Check(Convert.ToInt64(written["nextOffset"]) == offset + count, "Actual byte acknowledgements disagree.");
        }
        return (string)Result(await Send(host, "seal", new { uploadToken = token }))["artifactId"];
    }
    static object Intent(string artifact, string key = "commit") { return new { artifactId = artifact, snapshotKey = "snapshot", commitKey = key, suggestedName = "human.docx", sourcePaths = new[] { Path.Combine(root, "human.md") }, occupiedPaths = new string[0] }; }
    static async Task Run(string name, Func<string, Task> body)
    { if(selectedGroup!=null && selectedGroup!=name)return; string directory = Path.Combine(root, name); Directory.CreateDirectory(directory); await body(directory); groups++; Console.WriteLine("PASS: " + name); }

    static async Task All()
    {
        await Run("csv-reviewed-artifacts-retain-byte-identities", async directory => {
            foreach (string fixture in new[] { "reviewed-original.csv", "reviewed-fields.csv" }) {
                string input = Path.Combine(Environment.CurrentDirectory, "output", "2026-11-13-selection-ai-evidence", fixture);
                byte[] data = File.ReadAllBytes(input);
                string expected = fixture == "reviewed-original.csv" ? "85a596d0591b3ee57ceda06b2a051fa642a00b8424766f91ba4e164025ecb9f4" : "2bab7224e07b579681f48dd9fc801e58444450742fee3cabf95c26099aa2226a";
                Check(Hash(data) == expected, "The reviewed producer fixture identity changed.");
                string session = fixture == "reviewed-original.csv" ? "c0" : "c1";
                string target = Path.Combine(directory, fixture);
                using (var host = new NativeOutputHost(Path.Combine(directory, session), session, (name, format) => {
                    Check(name == "已核对提取结果.csv" && format == "csv", "Reviewed CSV lost its suggested name or sealed format."); return Task.FromResult(target);
                }, (p, s, o) => { Check(s.Length == 1 && s[0] == input, "Reviewed CSV lost its protected source path."); })) {
                    string artifact = await Upload(host, session, 0, data, "csv");
                    var result = Result(await Send(host, "commit", new { artifactId = artifact, snapshotKey = "snapshot", commitKey = "commit", suggestedName = "已核对提取结果.csv", sourcePaths = new[] { input }, occupiedPaths = new string[0] }));
                    Check((string)result["outcome"] == "committed" && Hash(File.ReadAllBytes(target)) == expected && Hash(File.ReadAllBytes(input)) == expected, "Reviewed CSV bytes or original fixture changed during commit.");
                }
            }
        });
        await Run("epub-produced-commit-close-and-unknown-receipt", async directory => {
            foreach (string fixture in new[] { "literal.epub", "chapter.epub" }) {
                byte[] data = File.ReadAllBytes(Path.Combine(Environment.CurrentDirectory, "output", "2026-11-13-epub-output", fixture));
                string target = Path.Combine(directory, fixture); int pickers = 0;
                var picker = new TaskCompletionSource<string>();
                var entered = new TaskCompletionSource<bool>();
                string session = fixture == "literal.epub" ? "p0" : "p1";
                using (var host = new NativeOutputHost(Path.Combine(directory, session), session, (name, format) => {
                    Check(format == "epub", "EPUB picker format was inferred from the name."); pickers++; entered.TrySetResult(true); return picker.Task;
                }, (p, s, o) => { }, null, null, fixture == "chapter.epub" ? (Func<Func<string>, string>)(commit => { commit(); throw new IOException("Lost final acknowledgement after actual move."); }) : null)) {
                    var capabilities = Result(await Send(host, "capabilities"));
                    Check(((System.Collections.IEnumerable)capabilities["formats"]).Cast<object>().Contains("epub"), "Implemented EPUB is not advertised.");
                    string artifact = await Upload(host, "epub", 0, data, "epub"); var intent = Intent(artifact);
                    var committing = Send(host, "commit", intent); await entered.Task;
                    Result(await Send(host, "cancel", new { taskId = "epub", epoch = 0 }));
                    Result(await Send(host, "release", new { artifactId = artifact }));
                    host.PauseAdmission(); var draining = host.Drain();
                    Check(!draining.IsCompleted, "Close discarded a pinned EPUB commit.");
                    picker.TrySetResult(target);
                    var result = Result(await committing); await draining;
                    string outcome = fixture == "chapter.epub" ? "unknown" : "committed";
                    Check((string)result["outcome"] == outcome && File.ReadAllBytes(target).SequenceEqual(data), "EPUB bytes or terminal outcome were lost.");
                    var receipt = Result(await Send(host, "status", new { commitKey = "commit" }));
                    Check((string)receipt["outcome"] == outcome && (string)receipt["byteVersion"] == Hash(data), "EPUB original receipt was not retained.");
                    host.ResumeAdmission(); Result(await Send(host, "commit", intent));
                    Check(pickers == 1 && File.ReadAllBytes(target).SequenceEqual(data), "EPUB terminal retry rewrote or repicked the target.");
                }
            }
        });
        await Run("csv-format-bound-commit-and-protection", async directory => {
            byte[] csv = new byte[] { 239, 187, 191 }.Concat(Encoding.UTF8.GetBytes("\"字段\",\"值\"\r\n\"多行\",\"一\n二\"\r\n")).ToArray();
            string destination = Path.Combine(directory, "reviewed.csv"); int pickers = 0, checks = 0;
            using (var host = new NativeOutputHost(Path.Combine(directory, "profile"), "csv", (name, format) => {
                Check(format == "csv" && name == "human.docx", "Picker trusted the suggested extension instead of the sealed format.");
                pickers++; return Task.FromResult(destination);
            }, (p, s, o) => { Check(s.Length == 1, "Source protection was omitted."); checks++; })) {
                var capabilities = Result(await Send(host, "capabilities"));
                Check(((System.Collections.IEnumerable)capabilities["formats"]).Cast<object>().Contains("csv"), "Implemented CSV is not advertised.");
                string artifact = await Upload(host, "csv", 0, csv, "csv"); var intent = Intent(artifact);
                var result = Result(await Send(host, "commit", intent));
                Check((string)result["outcome"] == "committed" && File.ReadAllBytes(destination).SequenceEqual(csv) && checks == 3, "CSV commit changed bytes or skipped target protection.");
                Result(await Send(host, "commit", intent));
                Check(pickers == 1 && (string)Result(await Send(host, "status", new { commitKey = "commit" }))["byteVersion"] == Hash(csv), "CSV retry rewrote bytes or lost the receipt.");
            }
            foreach (string failure in new[] { "extension", "cancel", "protected" }) {
                string target = Path.Combine(directory, failure + (failure == "extension" ? ".docx" : ".csv"));
                if (failure == "protected") File.WriteAllText(target, "source sentinel");
                using (var host = new NativeOutputHost(Path.Combine(directory, failure), failure, (name, format) => Task.FromResult(failure == "cancel" ? null : target), (p, s, o) => {
                    if (failure == "protected") throw new DocumentFileError("target-open", "Synthetic occupied target.");
                })) {
                    string artifact = await Upload(host, "csv", 0, csv, "csv");
                    var result = Result(await Send(host, "commit", Intent(artifact)));
                    Check((string)result["outcome"] == "not-committed" && (string)result["code"] == (failure == "extension" ? "output-extension" : failure == "cancel" ? "cancelled" : "target-open"), "CSV failure lost its definite no-write result.");
                    Check(failure == "protected" ? File.ReadAllText(target) == "source sentinel" : !File.Exists(target), "CSV failure wrote or replaced a target.");
                }
            }
        });
        await Run("new-destination-reservation-keeps-absent-branch", async directory => {
            string destination=Path.Combine(directory,"reserved.docx");
            using(var host=new NativeOutputHost(Path.Combine(directory,"profile"),"reserved",(name,format)=>Task.FromResult(destination),(p,s,o)=>{},null,path=>{
                Check(!File.Exists(path),"Preflight must observe an absent name.");
                // Exactly the guard-return -> expected-version gap: a later
                // creator must never be reclassified as an overwrite intent.
                File.WriteAllText(path,"created-after-reservation");return new Lease();
            })) {
                string artifact=await Upload(host);
                var result=Result(await Send(host,"commit",Intent(artifact)));
                Check((string)result["outcome"]=="not-committed" && (string)result["code"]=="export-conflict","Reservation gap incorrectly enabled replacement.");
                string recovery=(string)result["recoveryPath"];
                Check(File.ReadAllText(destination)=="created-after-reservation" && File.Exists(recovery) && File.ReadAllBytes(recovery).SequenceEqual(bytes),"Racing destination or fixed prepared bytes were lost.");
            }
        });
        await Run("strict-capabilities-and-session-without-allocating-files", async directory => {
            string data = Path.Combine(directory, "profile");
            using (var host = new NativeOutputHost(data, "strict", (name, format) => Task.FromResult<string>(null), (p, s, o) => { })) {
                var capabilities = Result(await Send(host, "capabilities"));
                Check((string)capabilities["hostSessionId"] == "strict" && Convert.ToInt32(capabilities["maxChunkBytes"]) == OutputArtifactStore.MaxChunkBytes, "Capabilities differ from actual implementation.");
                Reject(await Send(host, "begin", new { context = new { } }, "old-host"), "output-session");
                Reject(await Send(host, "capabilities", new { unexpected = true }), "output-invalid-request");
                var huge = Json.Deserialize<Dictionary<string, object>>(Json.Serialize(await host.Handle(new string('x', NativeOutputHost.MaxFrameCharacters + 1))));
                Reject(huge, "output-frame-limit"); Check(!Directory.Exists(data), "Capability or rejected request allocated a staging directory.");
            }
        });
        await Run("exact-binary-commit-idempotence-and-status", async directory => {
            string destination = Path.Combine(directory, "actual.docx"); int pickers = 0;
            using (var host = new NativeOutputHost(Path.Combine(directory, "profile"), "exact", (name, format) => { pickers++; return Task.FromResult(destination); }, (p, s, o) => { })) {
                string artifact = await Upload(host); var intent = Intent(artifact);
                var committed = Result(await Send(host, "commit", intent));
                Check((string)committed["outcome"] == "committed" && Hash(File.ReadAllBytes(destination)) == Hash(bytes), "Actual binary output bytes changed.");
                File.WriteAllText(destination, "later external edit");
                var duplicate = Result(await Send(host, "commit", intent));
                Check(pickers == 1 && (string)duplicate["outcome"] == "committed" && File.ReadAllText(destination) == "later external edit", "Duplicate intent reopened or rewrote the target.");
                Check((string)Result(await Send(host, "status", new { commitKey = "commit" }))["byteVersion"] == Hash(bytes), "Receipt lost fixed artifact identity.");
                Reject(await Send(host, "commit", new { artifactId = artifact, snapshotKey = "snapshot", commitKey = "commit", suggestedName = "changed.docx", sourcePaths = new string[0], occupiedPaths = new string[0] }), "output-commit-key-conflict");
                Result(await Send(host, "release", new { artifactId = artifact })); await host.Drain();
            }
            Check(!Directory.EnumerateFiles(Path.Combine(directory, "profile"), "*.upload", SearchOption.AllDirectories).Any(), "Disposed output left an upload.");
        });
        await Run("in-flight-duplicate-cancel-release-and-close-drain", async directory => {
            string destination = Path.Combine(directory, "accepted.docx");
            var entered = new TaskCompletionSource<bool>(); var picker = new TaskCompletionSource<string>(); int pickers = 0;
            using (var host = new NativeOutputHost(Path.Combine(directory, "profile"), "drain", (name, format) => { pickers++; entered.TrySetResult(true); return picker.Task; }, (p, s, o) => { })) {
                string artifact = await Upload(host); var intent = Intent(artifact);
                var first = Send(host, "commit", intent);
                Exception validationFailure = null;
                try {
                    await entered.Task;
                    var duplicate = Result(await Send(host, "commit", intent));
                    Check(pickers == 1 && (string)duplicate["phase"] == "selecting", "Duplicate accepted intent was executed again.");
                    var busy = Result(await Send(host, "commit", Intent(artifact, "another-key")));
                    Check(pickers == 1 && (string)busy["outcome"] == "not-committed" && (string)busy["code"] == "export-busy", "A competing commit queued a second system picker.");
                    Result(await Send(host, "cancel", new { taskId = "task", epoch = 0 }));
                    Result(await Send(host, "release", new { artifactId = artifact }));
                    host.PauseAdmission(); var draining = host.Drain();
                    Check(!draining.IsCompleted, "Close did not wait for the accepted commit.");
                    Reject(await Send(host, "begin", new { context = new { } }), "output-closing");
                    picker.TrySetResult(destination); var committed = Result(await first); await draining;
                    Check((string)committed["outcome"] == "committed" && Hash(File.ReadAllBytes(destination)) == Hash(bytes), "Already pinned commit bytes were lost after cancellation/release.");
                } catch (Exception failure) { validationFailure = failure; }
                finally { picker.TrySetResult(null); }
                await first;
                if (validationFailure != null) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(validationFailure).Throw();
            }
        });
        await Run("cancelled-system-selection-is-terminal-without-writing", async directory => {
            using (var host = new NativeOutputHost(Path.Combine(directory, "profile"), "cancel", (name, format) => Task.FromResult<string>(null), (p, s, o) => { })) {
                string artifact = await Upload(host); var cancelled = Result(await Send(host, "commit", Intent(artifact)));
                Check((string)cancelled["phase"] == "terminal" && (string)cancelled["outcome"] == "not-committed" && (string)cancelled["code"] == "cancelled", "Picker cancellation was reported as written or unknown.");
            }
            Check(Directory.GetFiles(directory, "*.docx").Length == 0, "Cancelled selection created a target.");
        });
        foreach (bool finalRace in new[] { false, true }) {
            await Run(finalRace ? "final-replace-race-keeps-competing-version" : "target-change-during-staging-preserves-target", async directory => {
                string target = Path.Combine(directory, "existing.docx"); File.WriteAllText(target, "selected bytes"); int checks = 0;
                using (var host = new NativeOutputHost(Path.Combine(directory, "profile"), finalRace ? "race" : "change", (name, format) => Task.FromResult(target), (p, s, o) => {
                    checks++; if (checks == (finalRace ? 3 : 2)) File.WriteAllText(target, "competing bytes");
                })) {
                    string artifact = await Upload(host); var result = Result(await Send(host, "commit", Intent(artifact)));
                    string retained = (string)result["recoveryPath"];
                    Check((string)result["outcome"] == (finalRace ? "committed-with-recovery" : "not-committed"), "The commit outcome does not match actual replacement.");
                    Check(finalRace ? Hash(File.ReadAllBytes(target)) == Hash(bytes) && File.ReadAllText(retained) == "competing bytes" : File.ReadAllText(target) == "competing bytes" && Hash(File.ReadAllBytes(retained)) == Hash(bytes), "External target or recovery bytes were lost.");
                }
            });
        }
    }
    static byte[] Fixture()
    {
        using (var memory = new MemoryStream()) {
            using (var zip = new ZipArchive(memory, ZipArchiveMode.Create, true)) {
                Add(zip, "[Content_Types].xml", Encoding.UTF8.GetBytes("<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"xml\" ContentType=\"application/xml\"/><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>"));
                Add(zip, "_rels/.rels", Encoding.UTF8.GetBytes("<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"r1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>"));
                Add(zip, "word/document.xml", Encoding.UTF8.GetBytes("<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:r><w:t>Native binary transport</w:t></w:r></w:p></w:body></w:document>"));
                byte[] opaque = new byte[400003]; new Random(9027).NextBytes(opaque); Add(zip, "custom/blob.bin", opaque);
            }
            return memory.ToArray();
        }
    }
    static void Add(ZipArchive zip, string name, byte[] value) { using (var stream = zip.CreateEntry(name, CompressionLevel.NoCompression).Open()) stream.Write(value, 0, value.Length); }
    static int Main(string[] args)
    {
        try { root = args[0]; selectedGroup=args.Length>1?args[1]:null; Directory.CreateDirectory(root); bytes = Fixture(); File.WriteAllBytes(Path.Combine(root, "transport-fixture.docx"), bytes); All().GetAwaiter().GetResult(); Check(groups>0,"No native output host group selected."); Console.WriteLine("ALL PASS: " + groups + " native output host groups"); return 0; }
        catch (Exception failure) { Console.Error.WriteLine(failure); return 1; }
    }
}
