using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal static class SaveReceiptTests
{
    private const string Host = "host-one", Epoch = "page-one", Owner = "document-one";
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 1024 * 1024 };
    private static int failures, cases;
    private static string root;
    internal static int Main(string[] args)
    {
        root = Path.GetFullPath(args[0]); Directory.CreateDirectory(root);
        if (args.Length == 2) {
            var journal = new SaveRestartJournal(JournalPath(args[1]));
            if (args[1] != "picker") {
                journal.BeforeWrite();
                var saved = DocumentFiles.Save(Path.Combine(root, args[1] + ".md"), "working draft", "utf-8", null);
                if (args[1] == "recorded") journal.Saved(saved);
            }
            Console.WriteLine("ready"); Console.Out.Flush(); Thread.Sleep(Timeout.Infinite); return 2;
        }
        Run("interrupted-host-preserves-picker-write-and-terminal-evidence", RestartJournal);
        Run("concurrent-in-flight-and-record-before-original-reply", ConcurrentReceipt);
        Run("exact-identities-and-unknown-never-mean-not-written", Identities);
        Run("duplicate-original-id-remains-rejected-after-ack", Duplicates);
        Run("capacity-reserves-terminal-metadata-and-never-evicts", Capacity);
        Run("success-metadata-is-immutable-and-body-free", ImmutableSuccess);
        Run("failure-preserves-native-outcome-and-reservation", Failures);
        Run("only-exact-terminal-can-be-acknowledged", Acknowledgements);
        Run("invalid-completion-cannot-replace-original-state", CompletionGuards);
        Run("large-content-digest-is-bounded-and-not-retained", LargeBody);
        Run("real-save-preserves-submitted-text-or-rejects-before-commit", ActualSaveContent);
        Console.WriteLine("RESULT " + (cases - failures) + " passed, " + failures + " failed");
        return failures == 0 ? 0 : 1;
    }
    private static void Run(string name, Action test)
    {
        cases++;
        try { test(); Console.WriteLine("PASS " + name); }
        catch (Exception error) { failures++; Console.WriteLine("FAIL " + name + ": " + error); }
    }
    private static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    private static void Expect(string code, Action action)
    {
        try { action(); }
        catch (DocumentFileError error) { Check(error.Code == code, "Expected " + code + ", got " + error.Code); return; }
        throw new Exception("Expected " + code + ".");
    }
    private static string Digest(string text) { return SaveReceiptLedger.ContentDigest(text); }
    private static string JournalPath(string id) { return SaveRestartJournal.PathFor(root, id, Host, Epoch, Owner, Digest("working draft")); }
    private static void RestartJournal()
    {
        foreach (var stage in new[] { "picker", "written", "recorded" }) {
            string journal = JournalPath(stage), path, encoding, version, digest;
            using (var child = Process.Start(new ProcessStartInfo(Assembly.GetExecutingAssembly().Location, "\"" + root + "\" " + stage) {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true
            })) {
                try {
                    var ready = child.StandardOutput.ReadLineAsync();
                    Check(ready.Wait(10000) && ready.Result == "ready", "Fixture did not reach interrupted boundary");
                    Check(SaveRestartJournal.Inspect(journal, out path, out encoding, out version, out digest) == "active", "Live writer must not be released.");
                } finally { if (!child.HasExited) child.Kill(); child.WaitForExit(); }
            }
            string status = SaveRestartJournal.Inspect(journal, out path, out encoding, out version, out digest);
            Check(status == (stage == "picker" ? "not-committed" : stage == "written" ? "unknown" : "saved"), "Unexpected evidence for " + stage + ": " + status);
            Check(File.Exists(Path.Combine(root, stage + ".md")) == (stage != "picker"), "Unexpected actual disk state.");
            if (status == "saved") {
                Check(SaveRestartJournal.VerifySavedFile(path, encoding, version, digest).content == "working draft", "Exact saved bytes must be recoverable.");
                File.WriteAllText(path, "later external edit");
                Check(SaveRestartJournal.VerifySavedFile(path, encoding, version, digest) == null, "External edits must reject adoption.");
            }
            SaveRestartJournal.Forget(journal);
            Check(SaveRestartJournal.Inspect(journal, out path, out encoding, out version, out digest) == "unknown", "Missing proof must stay unknown.");
        }
    }
    private static SaveReceiptLedger Ledger(int capacity = 4, int remembered = 100, int budget = SaveReceiptLedger.DefaultMetadataBudgetBytes)
    { return new SaveReceiptLedger(Host, capacity, remembered, budget); }
    private static void Begin(SaveReceiptLedger ledger, string request = "save-one", string content = "saved content")
    { ledger.Begin(request, Host, Epoch, Owner, Digest(content)); }
    private static SaveReceiptSnapshot Query(SaveReceiptLedger ledger, string request = "save-one")
    { return ledger.Query(request, Host, Epoch, Owner); }
    private static NativeSourceTicket Ticket(string path)
    { return new NativeSourceTicket { token = "reserved-token", epoch = Epoch, path = path, ownerId = "native-open-token", documentOwner = Owner }; }
    private static DocumentFile Metadata(string content = "saved content")
    {
        return new DocumentFile { name = "document.md", filePath = Path.Combine(root, "document.md"), assetRoot = root,
            content = content, fileVersion = new string('a', 64), encoding = "utf-8", lineEnding = "none", fileKind = "markdown", recoveryPath = Path.Combine(root, "document.moonreader-backup") };
    }
    private static SaveReceiptSnapshot Succeed(SaveReceiptLedger ledger, string request = "save-one")
    { DocumentFile document = Metadata(); return ledger.CompleteSuccess(request, Host, Epoch, Owner, document, Ticket(document.filePath)); }
    private static void Fail(SaveReceiptLedger ledger, string request = "save-one")
    { ledger.CompleteFailure(request, Host, Epoch, Owner, "io-error", "Original failure", null, Path.Combine(root, "failed.md"), "unknown"); }

    private static void ConcurrentReceipt()
    {
        var ledger = Ledger(); string path = Path.Combine(root, "concurrent.md"); const string content = "original save\r\n正文 🐈";
        using (var ioStarted = new ManualResetEventSlim())
        using (var allowIo = new ManualResetEventSlim()) {
            int writeCount = 0; SaveReceiptSnapshot beforeReply = null;
            ledger.Begin("concurrent", Host, Epoch, Owner, Digest(content));
            Task writer = Task.Run(() => {
                ioStarted.Set();
                if (!allowIo.Wait(TimeSpan.FromSeconds(10))) throw new Exception("Test did not release original I/O.");
                Interlocked.Increment(ref writeCount);
                DocumentFile saved = DocumentFiles.Save(path, content, "utf-8", null);
                ledger.CompleteSuccess("concurrent", Host, Epoch, Owner, saved, Ticket(path));
                // This is the publication boundary, not an assertion that the
                // production bridge has already been connected to the ledger.
                beforeReply = Query(ledger, "concurrent");
            });
            try {
                Check(ioStarted.Wait(TimeSpan.FromSeconds(10)), "Original I/O worker did not start.");
                Task[] readers = new Task[8];
                for (int i = 0; i < readers.Length; i++) readers[i] = Task.Run(() => {
                    for (int j = 0; j < 100; j++) {
                        SaveReceiptSnapshot receipt = Query(ledger, "concurrent");
                        Check(receipt.state == "in-flight" && receipt.ok == null && receipt.result == null, "A query invented an original I/O result.");
                    }
                });
                Check(Task.WaitAll(readers, TimeSpan.FromSeconds(10)), "Concurrent queries did not finish.");
                Check(writeCount == 0 && !File.Exists(path), "Query performed an original write.");
            } finally { allowIo.Set(); }
            Check(writer.Wait(TimeSpan.FromSeconds(10)), "Original I/O did not terminate.");
            Check(beforeReply.state == "terminal" && beforeReply.ok == true && beforeReply.savedContentDigest == Digest(content), "Terminal evidence did not precede simulated reply publication.");
            string version = DocumentFiles.FileVersion(path); DateTime modified = File.GetLastWriteTimeUtc(path);
            string serialized = Json.Serialize(beforeReply);
            for (int i = 0; i < 100; i++) Check(Json.Serialize(Query(ledger, "concurrent")) == serialized, "Read-only requery changed the receipt.");
            Check(writeCount == 1 && DocumentFiles.FileVersion(path) == version && File.GetLastWriteTimeUtc(path) == modified, "Requery repeated or modified the write.");
        }
    }
    private static void Identities()
    {
        var ledger = Ledger(); Begin(ledger); Succeed(ledger);
        SaveReceiptSnapshot[] unknown = {
            ledger.Query("missing", Host, Epoch, Owner), ledger.Query("save-one", "host-two", Epoch, Owner),
            ledger.Query("save-one", Host, "page-two", Owner), ledger.Query("save-one", Host, Epoch, "document-two"),
            ledger.Query("SAVE-ONE", Host, Epoch, Owner), ledger.Query("save-one", Host, "PAGE-ONE", Owner),
            ledger.Query(null, Host, Epoch, Owner), new SaveReceiptLedger("new-host").Query("save-one", Host, Epoch, Owner)
        };
        foreach (SaveReceiptSnapshot receipt in unknown)
            Check(receipt.state == "unknown" && receipt.ok == null && receipt.result == null && receipt.code == null && receipt.outputOutcome == null, "Unknown identity was presented as a save outcome.");
        Check(Query(ledger).state == "terminal" && Query(ledger).ok == true, "Mismatched query erased the exact receipt.");
        Expect("save-receipt-identity", () => ledger.Begin("new-id", "host-two", Epoch, Owner, Digest("text")));
        Expect("invalid-request", () => ledger.Begin("new-id", Host, "", Owner, Digest("text")));
        Expect("invalid-request", () => ledger.Begin("new-id", Host, Epoch, Owner, "not-a-digest"));
    }
    private static void Duplicates()
    {
        var ledger = Ledger(); Begin(ledger);
        Expect("save-receipt-duplicate", () => Begin(ledger));
        Expect("save-receipt-duplicate", () => ledger.Begin("save-one", Host, "other-epoch", "other-owner", Digest("changed")));
        Succeed(ledger); Expect("save-receipt-duplicate", () => Begin(ledger));
        Check(ledger.Acknowledge("save-one", Host, Epoch, Owner), "Terminal acknowledgement failed.");
        Expect("save-receipt-duplicate", () => Begin(ledger));
        Check(Query(ledger).state == "unknown", "Acknowledged result remained live.");
    }
    private static void Capacity()
    {
        var ledger = Ledger(2); Begin(ledger, "pending"); Begin(ledger, "done"); Succeed(ledger, "done");
        Expect("save-receipt-full", () => Begin(ledger, "third"));
        Check(Query(ledger, "pending").state == "in-flight" && Query(ledger, "done").state == "terminal", "Capacity pressure evicted an unacknowledged receipt.");
        Check(!ledger.Acknowledge("pending", Host, Epoch, Owner), "Capacity pressure permitted in-flight acknowledgement.");
        Check(ledger.Acknowledge("done", Host, Epoch, Owner), "Terminal slot was not released.");
        Begin(ledger, "third"); Check(Query(ledger, "pending").state == "in-flight", "Released slot overwrote another receipt.");
        var budget = Ledger(4, 100, SaveReceiptLedger.ReservedMetadataBytesPerReceipt);
        Begin(budget); Expect("save-receipt-full", () => Begin(budget, "over-budget"));
        // Worst native path-shaped fields still fit the metadata already reserved.
        string longPath = new string('p', 32768); string longMessage = new string('m', SaveReceiptLedger.MaxErrorCharacters + 1);
        budget.CompleteFailure("save-one", Host, Epoch, Owner, "conflict-recovery", longMessage, longPath, longPath, "committed-with-recovery", Ticket(longPath));
        SaveReceiptSnapshot receipt = Query(budget);
        Check(receipt.state == "terminal" && receipt.recoveryPath == longPath && receipt.outputPath == longPath && receipt.source.path == longPath, "Terminal metadata was lost after accepting I/O.");
        Check(receipt.error.Length == SaveReceiptLedger.MaxErrorCharacters && receipt.errorTruncated && Json.Serialize(receipt).Length * 2 < SaveReceiptLedger.ReservedMetadataBytesPerReceipt, "Reserved terminal metadata budget was insufficient.");
        var successBudget = Ledger(1, 100, SaveReceiptLedger.ReservedMetadataBytesPerReceipt);
        Begin(successBudget); DocumentFile longDocument = Metadata();
        longDocument.name = new string('n', 255); longDocument.filePath = new string('p', 32768);
        longDocument.assetRoot = new string('p', 32768); longDocument.recoveryPath = new string('p', 32768);
        successBudget.CompleteSuccess("save-one", Host, Epoch, Owner, longDocument, Ticket(new string('p', 32768)));
        SaveReceiptSnapshot longSuccess = Query(successBudget);
        // Source reservation and save decoding can return separately allocated
        // equal path strings. Count their actual references, not string equality.
        Check(longSuccess.state == "terminal" && longSuccess.result.filePath == longPath && longSuccess.result.recoveryPath == longPath,
            "Worst native success paths were lost after accepting I/O.");
        Check(RetainedStringBytes(successBudget, new HashSet<object>(new ReferenceComparer())) < SaveReceiptLedger.ReservedMetadataBytesPerReceipt,
            "Success metadata exceeded its reserved in-memory budget.");
        var remembered = Ledger(1, 2);
        Begin(remembered, "first"); Fail(remembered, "first"); remembered.Acknowledge("first", Host, Epoch, Owner);
        Begin(remembered, "second"); Fail(remembered, "second"); remembered.Acknowledge("second", Host, Epoch, Owner);
        Expect("save-receipt-full", () => Begin(remembered, "third"));
        Expect("save-receipt-duplicate", () => Begin(remembered, "first"));
        Check(Query(remembered, "third").state == "unknown", "A rejected request acquired a false receipt.");
    }
    private static void ImmutableSuccess()
    {
        var ledger = Ledger(); Begin(ledger); DocumentFile document = Metadata(); NativeSourceTicket ticket = Ticket(document.filePath);
        string originalPath = document.filePath, originalVersion = document.fileVersion, originalRecovery = document.recoveryPath;
        SaveReceiptSnapshot receipt = ledger.CompleteSuccess("save-one", Host, Epoch, Owner, document, ticket);
        document.name = "changed"; document.filePath = "changed"; document.content = "changed"; document.fileVersion = "changed"; document.recoveryPath = "changed";
        ticket.path = "changed"; ticket.token = "changed"; ticket.ownerId = "changed"; ticket.documentOwner = "changed";
        receipt = Query(ledger);
        Check(receipt.ok == true && receipt.result.filePath == originalPath && receipt.result.fileVersion == originalVersion && receipt.result.recoveryPath == originalRecovery, "Mutable document changed retained evidence.");
        Check(receipt.source.path == originalPath && receipt.source.documentOwner == Owner && receipt.result.sourceToken == "reserved-token" && receipt.result.sourceOwner == "native-open-token" && receipt.result.sourceHostSessionId == Host, "Mutable source ticket changed retained evidence.");
        Check(receipt.submittedContentDigest == Digest("saved content") && receipt.savedContentDigest == receipt.submittedContentDigest, "Successful content digests differ.");
        string wire = Json.Serialize(receipt);
        Check(!wire.Contains("\"content\"") && !wire.Contains("saved content"), "Receipt wire retained a document body.");
    }
    private static void Failures()
    {
        var ledger = Ledger(); Begin(ledger);
        string recovery = Path.Combine(root, "competing.moonreader-backup"), output = Path.Combine(root, "target.md"); NativeSourceTicket ticket = Ticket(output);
        ledger.CompleteFailure("save-one", Host, Epoch, Owner, "conflict-recovery", "Original native failure", recovery, output, "committed-with-recovery", ticket);
        ticket.token = "mutated";
        SaveReceiptSnapshot receipt = Query(ledger);
        Check(receipt.state == "terminal" && receipt.ok == false && receipt.code == "conflict-recovery" && receipt.error == "Original native failure", "Original failure changed.");
        Check(receipt.recoveryPath == recovery && receipt.outputPath == output && receipt.outputOutcome == "committed-with-recovery" && receipt.source.token == "reserved-token", "Recovery outcome or reserved ticket changed.");
        Begin(ledger, "unknown-write"); Fail(ledger, "unknown-write");
        Check(Query(ledger, "unknown-write").outputOutcome == "unknown", "Terminal query turned an uncertain write into not-committed.");
        Begin(ledger, "no-outcome"); ledger.CompleteFailure("no-outcome", Host, Epoch, Owner, "conflict", "Original conflict");
        Check(Query(ledger, "no-outcome").outputOutcome == null && Query(ledger, "no-outcome").source == null, "Ledger invented a disk outcome or reservation.");
    }
    private static void Acknowledgements()
    {
        var ledger = Ledger(); Begin(ledger);
        Check(!ledger.Acknowledge("save-one", Host, Epoch, Owner) && Query(ledger).state == "in-flight", "In-flight acknowledgement lost evidence.");
        Succeed(ledger);
        Check(!ledger.Acknowledge("save-one", "different-host", Epoch, Owner) && !ledger.Acknowledge("save-one", Host, "different-epoch", Owner)
            && !ledger.Acknowledge("save-one", Host, Epoch, "different-owner") && !ledger.Acknowledge("missing", Host, Epoch, Owner), "Mismatched acknowledgement succeeded.");
        Check(Query(ledger).state == "terminal", "Wrong acknowledgement erased the terminal receipt.");
        Check(ledger.Acknowledge("save-one", Host, Epoch, Owner) && !ledger.Acknowledge("save-one", Host, Epoch, Owner) && Query(ledger).state == "unknown", "Exact terminal acknowledgement did not release exactly once.");
    }
    private static void CompletionGuards()
    {
        var ledger = Ledger(); Begin(ledger);
        Expect("save-receipt-identity", () => ledger.CompleteFailure("missing", Host, Epoch, Owner, "io-error", "failure"));
        Expect("save-receipt-identity", () => ledger.CompleteFailure("save-one", Host, "older-epoch", Owner, "io-error", "failure"));
        DocumentFile document = Metadata(); NativeSourceTicket ticket = Ticket(document.filePath); ticket.documentOwner = "other-document";
        Expect("save-receipt-identity", () => ledger.CompleteSuccess("save-one", Host, Epoch, Owner, document, ticket));
        ticket.documentOwner = Owner; ticket.path = "other-path";
        Expect("save-receipt-identity", () => ledger.CompleteSuccess("save-one", Host, Epoch, Owner, document, ticket));
        Check(Query(ledger).state == "in-flight", "Invalid completion manufactured a terminal result.");
        Succeed(ledger); string terminal = Json.Serialize(Query(ledger));
        Expect("save-receipt-terminal", () => Fail(ledger));
        Expect("save-receipt-terminal", () => Succeed(ledger));
        Check(Json.Serialize(Query(ledger)) == terminal, "A second completion replaced the original result.");
    }
    private static void LargeBody()
    {
        string body = new string('大', 8 * 1024 * 1024) + "\ud83d\udc08\r\n";
        var ledger = Ledger(); string digest = Digest(body);
        // Cross an encoder chunk boundary in the middle of a surrogate pair.
        string boundary = new string('a', 4095) + "🐈" + new string('b', 4096);
        using (SHA256 hash = SHA256.Create())
            Check(Digest(boundary) == BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(boundary))).Replace("-", "").ToLowerInvariant(), "Chunked UTF-8 digest changed a split surrogate pair.");
        ledger.Begin("large", Host, Epoch, Owner, digest);
        DocumentFile document = Metadata(body); ledger.CompleteSuccess("large", Host, Epoch, Owner, document, Ticket(document.filePath));
        var visited = new HashSet<object>(new ReferenceComparer());
        AssertNoBodyReference(ledger, body, visited);
        SaveReceiptSnapshot receipt = Query(ledger, "large");
        Check(receipt.savedContentDigest == digest && Json.Serialize(receipt).Length < 4096, "Large body inflated the receipt or changed its digest.");
        Check(Digest("") == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "Empty-body digest changed.");
    }
    private static void AssertNoBodyReference(object value, string body, HashSet<object> visited)
    {
        if (value == null || !visited.Add(value)) return;
        Check(!Object.ReferenceEquals(value, body), "Ledger retained the original large body.");
        Type type = value.GetType();
        if (value is string) { Check(((string)value).Length < 65536, "Ledger retained a copy of the large body."); return; }
        if (type.IsPrimitive || type.IsEnum) return;
        if (value is System.Collections.IDictionary) {
            foreach (System.Collections.DictionaryEntry entry in (System.Collections.IDictionary)value) {
                AssertNoBodyReference(entry.Key, body, visited); AssertNoBodyReference(entry.Value, body, visited);
            }
            return;
        }
        if (value is System.Collections.IEnumerable) {
            foreach (object item in (System.Collections.IEnumerable)value) AssertNoBodyReference(item, body, visited);
            return;
        }
        if (type.Assembly != typeof(SaveReceiptLedger).Assembly) return;
        foreach (FieldInfo field in type.GetFields(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic))
            AssertNoBodyReference(field.GetValue(value), body, visited);
    }
    private static long RetainedStringBytes(object value, HashSet<object> visited)
    {
        if (value == null || !visited.Add(value)) return 0;
        if (value is string) return 2L * ((string)value).Length;
        long bytes = 0; Type type = value.GetType();
        if (type.IsPrimitive || type.IsEnum) return 0;
        if (value is System.Collections.IDictionary) {
            foreach (System.Collections.DictionaryEntry entry in (System.Collections.IDictionary)value) {
                bytes += RetainedStringBytes(entry.Key, visited); bytes += RetainedStringBytes(entry.Value, visited);
            }
        } else if (value is System.Collections.IEnumerable) {
            foreach (object item in (System.Collections.IEnumerable)value) bytes += RetainedStringBytes(item, visited);
        } else if (type.Assembly == typeof(SaveReceiptLedger).Assembly) {
            foreach (FieldInfo field in type.GetFields(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic))
                bytes += RetainedStringBytes(field.GetValue(value), visited);
        }
        return bytes;
    }
    private sealed class ReferenceComparer : IEqualityComparer<object>
    {
        public new bool Equals(object left, object right) { return Object.ReferenceEquals(left, right); }
        public int GetHashCode(object value) { return System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(value); }
    }
    private static void ActualSaveContent()
    {
        string[] encodings = { "utf-8", "utf-8-bom", "utf-16le", "utf-16be", "utf-16le-no-bom", "utf-16be-no-bom", "gb18030" };
        const string ordinary = "first\r\n正文\nlast\r";
        foreach (string encoding in encodings) {
            string path = Path.Combine(root, "roundtrip-" + encoding + ".md");
            DocumentFile saved = DocumentFiles.Save(path, ordinary, encoding, null);
            Check(saved.content == ordinary && saved.fileVersion == DocumentFiles.FileVersion(path), "Real ordinary save did not return its written content/version: " + encoding);
        }
        const string bomText = "\ufeffleading content"; string bomPath = Path.Combine(root, "leading-feff.md");
        var ledger = Ledger(); Begin(ledger, "ambiguous", bomText);
        bool mayHaveCommitted = false;
        try {
            DocumentFiles.Save(bomPath, bomText, "utf-8", null, () => mayHaveCommitted = true);
            throw new Exception("A leading FEFF must not be consumed as a signature on reopen.");
        } catch (DocumentFileError error) {
            Check(error.Code == "encoding-error" && !mayHaveCommitted && !File.Exists(bomPath), "Lossy save was not rejected before commit.");
            ledger.CompleteFailure("ambiguous", Host, Epoch, Owner, error.Code, error.Message, null, bomPath, "not-committed");
        }
        SaveReceiptSnapshot rejected = Query(ledger, "ambiguous");
        Check(rejected.ok == false && rejected.code == "encoding-error" && rejected.outputOutcome == "not-committed" &&
            rejected.savedContentDigest == null && rejected.submittedContentDigest == Digest(bomText), "Failed save claimed written content.");

        Begin(ledger, "bom", bomText);
        DocumentFile exact = DocumentFiles.Save(bomPath, bomText, "utf-8-bom", null);
        SaveReceiptSnapshot receipt = ledger.CompleteSuccess("bom", Host, Epoch, Owner, exact, Ticket(bomPath));
        Check(DocumentFiles.Read(bomPath).content == bomText && receipt.savedContentDigest == receipt.submittedContentDigest,
            "An explicit UTF-8 signature must preserve the leading FEFF in the document.");
        Check(receipt.result.fileVersion == DocumentFiles.FileVersion(bomPath) && receipt.result.encoding == "utf-8-bom",
            "Receipt metadata did not reflect actual native decoding.");
    }
}
