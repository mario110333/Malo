using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal sealed class OutputCommitRecord
{
    public string commitKey { get; set; }
    public string artifactId { get; set; }
    public string snapshotKey { get; set; }
    public long byteLength { get; set; }
    public string byteVersion { get; set; }
    public string phase { get; set; }
    public string outcome { get; set; }
    public string outputPath { get; set; }
    public string recoveryPath { get; set; }
    public string code { get; set; }
    public string cleanupCode { get; set; }
}

// A narrow host-session service. System pickers and live source protection
// remain native callbacks; no frontend-supplied temporary path is accepted.
internal sealed class NativeOutputHost : IDisposable
{
    internal const int Protocol = 1, MaxFrameCharacters = 512 * 1024;
    internal readonly string SessionId;
    private readonly string dataDirectory;
    private readonly Func<string, string, Task<string>> chooseTarget;
    private readonly Action<string, string[], string[]> validateTarget;
    private readonly Func<Action> enterOutput;
    private readonly Func<string, IDisposable> guardNewDestination;
    private readonly Func<Func<string>, string> orderFinal;
    private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = MaxFrameCharacters };
    private readonly object gate = new object(), queueGate = new object();
    private readonly Dictionary<string, CommitIntent> commits = new Dictionary<string, CommitIntent>(StringComparer.Ordinal);
    private readonly Dictionary<string, OutputArtifactInfo> sealedArtifacts = new Dictionary<string, OutputArtifactInfo>(StringComparer.Ordinal);
    private readonly Dictionary<string, Task> active = new Dictionary<string, Task>(StringComparer.Ordinal);
    private Task queue = Task.FromResult(true);
    private OutputArtifactStore store;
    private bool closing, disposed, ownOutputBusy;
    private sealed class CommitIntent { internal string Fingerprint; internal OutputCommitRecord Record; }
    internal NativeOutputHost(string directory, string sessionId, Func<string, string, Task<string>> picker, Action<string, string[], string[]> protection, Func<Action> admission = null, Func<string, IDisposable> newDestinationGuard = null, Func<Func<string>, string> finalOrdering = null)
    { dataDirectory = directory; SessionId = sessionId; chooseTarget = picker; validateTarget = protection; enterOutput = admission ?? EnterOwnOutput; guardNewDestination = newDestinationGuard; orderFinal = finalOrdering; }
    private Action EnterOwnOutput()
    {
        lock (gate) { if (ownOutputBusy) throw Error("export-busy", "An export is already running."); ownOutputBusy = true; }
        return () => { lock (gate) ownOutputBusy = false; };
    }

    internal async Task<object> Handle(string wire)
    {
        string requestId = "", operation = "";
        TaskCompletionSource<bool> completion = null;
        try {
            if (wire == null || wire.Length > MaxFrameCharacters) throw Error("output-frame-limit", "Output frame exceeds the supported bound.");
            var request = Dict(json.DeserializeObject(wire));
            requestId = Text(request, "requestId", 128); operation = Text(request, "operation", 32);
            int protocol = (int)Number(request, "protocol", Int32.MaxValue);
            if (protocol != Protocol) throw Error("output-protocol", "Unsupported native output protocol.");
            string[] fields;
            switch (operation) {
                case "capabilities": fields = new string[0]; break;
                case "begin": fields = new[] { "context" }; break;
                case "write": fields = new[] { "uploadToken", "offset", "base64" }; break;
                case "seal": fields = new[] { "uploadToken" }; break;
                case "commit": fields = new[] { "artifactId", "snapshotKey", "commitKey", "suggestedName", "sourcePaths", "occupiedPaths" }; break;
                case "status": fields = new[] { "commitKey" }; break;
                case "cancel": fields = new[] { "taskId", "epoch" }; break;
                case "release": fields = new[] { "artifactId" }; break;
                default: throw Error("output-operation", "Unsupported native output operation.");
            }
            Keys(request, new[] { "protocol", "requestId", "operation" }.Concat(operation == "capabilities" ? new string[0] : new[] { "hostSessionId" }).Concat(fields).ToArray());
            if (operation != "capabilities" && Text(request, "hostSessionId", 128) != SessionId) throw Error("output-session", "The output belongs to another native host session.");
            lock (gate) {
                if (disposed || closing && operation != "status" && operation != "cancel" && operation != "release") throw Error("output-closing", "Native output admission is closed.");
                if (active.ContainsKey(requestId)) throw Error("output-request-id", "Duplicate in-flight output request identity.");
                if (active.Count >= (operation == "status" ? 17 : 16)) throw Error("output-busy", "Too many pending native output requests.");
                completion = new TaskCompletionSource<bool>(); active.Add(requestId, completion.Task);
            }
            object result;
            if (operation == "capabilities") result = new { protocol = Protocol, hostSessionId = SessionId,
                operations = new[] { "capabilities", "begin", "write", "seal", "commit", "status", "cancel", "release" }, formats = new[] { "docx", "epub", "csv" },
                maxChunkBytes = OutputArtifactStore.MaxChunkBytes, maxArtifactBytes = OutputArtifactStore.MaxArtifactBytes,
                maxTotalBytes = OutputArtifactStore.MaxTotalBytes, maxItems = OutputArtifactStore.MaxItems, maxTasks = OutputArtifactStore.MaxTasks };
            else if (operation == "begin") {
                OutputUploadSpec spec = Context(Dict(request["context"]));
                result = await Io(() => {
                    var upload = Store.Begin(spec);
                    lock (gate) foreach (string key in sealedArtifacts.Where(pair => pair.Value.context.taskId == spec.taskId && pair.Value.context.epoch < spec.epoch).Select(pair => pair.Key).ToArray()) sealedArtifacts.Remove(key);
                    return upload;
                });
            } else if (operation == "write") {
                string token = Text(request, "uploadToken", 128), encoded = Text(request, "base64", ((OutputArtifactStore.MaxChunkBytes + 2) / 3) * 4);
                long offset = Number(request, "offset", OutputArtifactStore.MaxArtifactBytes);
                long next = await Io(() => Store.Write(token, offset, encoded)); result = new { uploadToken = token, nextOffset = next };
            } else if (operation == "seal") {
                string token = Text(request, "uploadToken", 128);
                OutputArtifactInfo info = await Io(() => { var artifact = Store.Seal(token); lock (gate) sealedArtifacts[artifact.artifactId] = artifact; return artifact; });
                result = info;
            } else if (operation == "commit") result = await Commit(request);
            else if (operation == "status") {
                string key = Text(request, "commitKey", 128);
                lock (gate) {
                    CommitIntent intent;
                    if (!commits.TryGetValue(key, out intent)) throw Error("output-commit-unavailable", "This host has no receipt for that commit identity.");
                    result = Copy(intent.Record);
                }
            } else if (operation == "cancel") {
                string task = Text(request, "taskId", 128); int epoch = (int)Number(request, "epoch", Int32.MaxValue);
                await Io(() => {
                    Store.Cancel(task, epoch);
                    lock (gate) foreach (string key in sealedArtifacts.Where(pair => pair.Value.context.taskId == task && pair.Value.context.epoch <= epoch).Select(pair => pair.Key).ToArray()) sealedArtifacts.Remove(key);
                    return true;
                });
                result = new { taskId = task, epoch = epoch, cancelled = true };
            } else {
                string artifact = Text(request, "artifactId", 128);
                await Io(() => { Store.Release(artifact); lock (gate) sealedArtifacts.Remove(artifact); return true; });
                result = new { artifactId = artifact, released = true };
            }
            return new { type = "output-result", protocol = Protocol, requestId = requestId, operation = operation, hostSessionId = SessionId, ok = true, result = result, error = (object)null };
        } catch (Exception failure) {
            var known = failure as DocumentFileError;
            string message = failure.Message ?? "Native output failed.";
            return new { type = "output-result", protocol = Protocol, requestId = requestId, operation = operation, hostSessionId = SessionId, ok = false, result = (object)null,
                error = new { code = known == null ? "output-io-error" : known.Code, message = message.Substring(0, Math.Min(2048, message.Length)) } };
        } finally {
            if (completion != null) { lock (gate) active.Remove(requestId); completion.TrySetResult(true); }
        }
    }

    private async Task<OutputCommitRecord> Commit(Dictionary<string, object> request)
    {
        string artifact = Text(request, "artifactId", 128), snapshot = Text(request, "snapshotKey", 128), key = Text(request, "commitKey", 128);
        string name = Text(request, "suggestedName", 255);
        string[] sources = Paths(request, "sourcePaths"), occupied = Paths(request, "occupiedPaths");
        string fingerprint = json.Serialize(new { artifactId = artifact, snapshotKey = snapshot, commitKey = key, suggestedName = name, sourcePaths = sources, occupiedPaths = occupied });
        OutputCommitRecord record;
        Task<OutputArtifactLease> acquiring;
        Action releaseOutput;
        lock (gate) {
            CommitIntent previous;
            if (commits.TryGetValue(key, out previous)) {
                if (previous.Fingerprint != fingerprint) throw Error("output-commit-key-conflict", "A commit identity cannot change its intent.");
                return Copy(previous.Record);
            }
            if (commits.Count >= 64) throw Error("output-receipt-limit", "This host session has reached its retained commit receipt bound.");
            OutputArtifactInfo info;
            if (!sealedArtifacts.TryGetValue(artifact, out info) || info.context.snapshotKey != snapshot) throw Error("output-artifact-unavailable", "The requested sealed artifact is unavailable.");
            record = new OutputCommitRecord { commitKey = key, artifactId = artifact, snapshotKey = snapshot, byteLength = info.byteLength, byteVersion = info.byteVersion, phase = "selecting" };
            commits.Add(key, new CommitIntent { Fingerprint = fingerprint, Record = record });
            try { releaseOutput = enterOutput(); }
            catch (Exception failure) {
                var known = failure as DocumentFileError;
                Finish(record, "not-committed", known == null ? "output-admission-failed" : known.Code, null);
                return Copy(record);
            }
            // FIFO registration pins before any subsequently accepted new epoch
            // or cancel job can revoke this commit's artifact eligibility.
            acquiring = Io(() => Store.Acquire(artifact, snapshot));
        }
        OutputArtifactLease lease = null;
        IDisposable destinationLease = null;
        string temporary = null;
        bool prepared = false, commitStarted = false, ownsTemporary = false;
        try {
            lease = await acquiring;
            string extension = OutputArtifactStore.ExtensionFor(lease.Info.format);
            string destination = await chooseTarget(name, lease.Info.format);
            if (String.IsNullOrEmpty(destination)) throw Error("cancelled", "The system output picker was cancelled.");
            destination = Path.GetFullPath(destination);
            if (!String.Equals(Path.GetExtension(destination), extension, StringComparison.OrdinalIgnoreCase))
                throw Error("output-extension", "The destination extension must match the sealed output format.");
            lock (gate) record.outputPath = destination;
            validateTarget(destination, sources, occupied);
            ExportTargetVersion expected;
            if (guardNewDestination != null) {
                destinationLease = await Io(() => guardNewDestination(destination));
                // This callback reserves a new name. Never recapture after it:
                // a file appearing in that gap must not enable Replace.
                expected = new ExportTargetVersion(destination, null);
            } else expected = await Io(() => DocumentExports.CaptureTargetVersion(destination));
            lock (gate) record.phase = "staging";
            temporary = Path.Combine(Path.GetDirectoryName(destination), ".malo-output-" + Guid.NewGuid().ToString("N") + extension);
            string staged = temporary;
            await Io(() => {
                using (var stream = new FileStream(staged, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                    ownsTemporary = true;
                    using (var input = new FileStream(lease.FilePath, FileMode.Open, FileAccess.Read, FileShare.Read)) input.CopyTo(stream, 64 * 1024);
                    if (stream.Length != lease.Info.byteLength) throw Error("output-length", "The copied artifact length changed.");
                    stream.Flush(true);
                }
                if (DocumentFiles.FileVersion(staged) != lease.Info.byteVersion) throw Error("output-hash", "The copied artifact hash changed.");
                return true;
            });
            prepared = true;
            // Recheck before the queue and adjacent to final Move/Replace.
            // The protection callback must use a thread-safe native snapshot.
            validateTarget(destination, sources, occupied);
            lock (gate) record.phase = "committing";
            commitStarted = true;
            string recovery = await Io(() => orderFinal == null ? DocumentExports.CommitPreparedFile(staged, expected, () => validateTarget(destination, sources, occupied)) : orderFinal(() => DocumentExports.CommitPreparedFile(staged, expected, () => validateTarget(destination, sources, occupied))));
            temporary = null;
            Finish(record, "committed", null, recovery);
        } catch (Exception failure) {
            var known = failure as DocumentFileError;
            string outcome = known != null && known.OutputOutcome != null ? known.OutputOutcome : commitStarted ? "unknown" : "not-committed";
            string recovery = known == null ? null : known.RecoveryPath;
            if (prepared && temporary != null && File.Exists(temporary)) { if (recovery == null) recovery = temporary; temporary = null; }
            Finish(record, outcome, known == null ? "output-io-error" : known.Code, recovery);
        } finally {
            if (temporary != null && ownsTemporary) {
                try { File.Delete(temporary); }
                catch { lock (gate) { record.cleanupCode = "output-cleanup-failed"; if (record.recoveryPath == null) record.recoveryPath = temporary; } }
            }
            if (lease != null) {
                try { lease.Dispose(); }
                catch (Exception) { lock (gate) record.cleanupCode = "output-cleanup-failed"; }
            }
            try { if (destinationLease != null) destinationLease.Dispose(); }
            catch (Exception) { lock (gate) record.cleanupCode = "output-cleanup-failed"; }
            finally { releaseOutput(); }
        }
        return CopyLocked(record);
    }

    private OutputArtifactStore Store { get { if (store == null) store = new OutputArtifactStore(dataDirectory, SessionId); return store; } }
    private Task<T> Io<T>(Func<T> operation)
    {
        lock (queueGate) {
            Task<T> next = queue.ContinueWith(previous => operation(), TaskScheduler.Default);
            queue = next.ContinueWith(completed => GC.KeepAlive(completed.Exception), TaskScheduler.Default);
            return next;
        }
    }
    private void Finish(OutputCommitRecord record, string outcome, string code, string recovery)
    { lock (gate) { record.phase = "terminal"; record.outcome = outcome; record.code = code; record.recoveryPath = recovery; } }
    private OutputCommitRecord CopyLocked(OutputCommitRecord record) { lock (gate) return Copy(record); }
    private static OutputCommitRecord Copy(OutputCommitRecord r)
    { return new OutputCommitRecord { commitKey = r.commitKey, artifactId = r.artifactId, snapshotKey = r.snapshotKey, byteLength = r.byteLength, byteVersion = r.byteVersion, phase = r.phase, outcome = r.outcome, outputPath = r.outputPath, recoveryPath = r.recoveryPath, code = r.code, cleanupCode = r.cleanupCode }; }
    internal void PauseAdmission() { lock (gate) closing = true; }
    internal void ResumeAdmission() { lock (gate) if (!disposed) closing = false; }
    internal bool CanRevealPath(string path)
    {
        // Receipt access is independent from the live-open protection registry.
        lock (gate) return commits.Values.Any(intent =>
            String.Equals(intent.Record.outputPath, path, StringComparison.OrdinalIgnoreCase) ||
            String.Equals(intent.Record.recoveryPath, path, StringComparison.OrdinalIgnoreCase));
    }
    internal async Task Drain()
    {
        while (true) {
            Task[] pending; lock (gate) pending = active.Values.ToArray();
            if (pending.Length == 0) break;
            await Task.WhenAll(pending);
        }
        Task tail; lock (queueGate) tail = queue;
        await tail;
    }
    public void Dispose()
    {
        lock (gate) { if (active.Count != 0) throw Error("output-pending", "Wait for accepted output work before disposing."); closing = true; disposed = true; }
        if (store != null) store.Dispose();
    }
    private static DocumentFileError Error(string code, string message) { return new DocumentFileError(code, message); }
    private static Dictionary<string, object> Dict(object value)
    { var result = value as Dictionary<string, object>; if (result == null) throw Error("output-invalid-request", "Expected a bounded output object."); return result; }
    private static void Keys(Dictionary<string, object> value, string[] required)
    { if (value.Count != required.Length || required.Any(key => !value.ContainsKey(key))) throw Error("output-invalid-request", "Unexpected or missing output fields."); }
    private static string Text(Dictionary<string, object> value, string key, int maximum)
    {
        object field; if (!value.TryGetValue(key, out field) || !(field is string)) throw Error("output-invalid-request", "Invalid output text field.");
        string text = (string)field;
        if (String.IsNullOrWhiteSpace(text) || text.Length > maximum || text.Any(character => Char.IsControl(character))) throw Error("output-invalid-request", "Output text exceeds its supported bounds.");
        return text;
    }
    private static long Number(Dictionary<string, object> value, string key, long maximum)
    {
        object field; if (!value.TryGetValue(key, out field) || !(field is int || field is long || field is decimal || field is double)) throw Error("output-invalid-request", "Invalid output integer.");
        double number = Convert.ToDouble(field);
        if (Double.IsNaN(number) || Double.IsInfinity(number) || number < 0 || number > maximum || Math.Truncate(number) != number) throw Error("output-invalid-request", "Output integer exceeds its supported bound.");
        return (long)number;
    }
    private static string[] Paths(Dictionary<string, object> value, string key)
    {
        object field; if (!value.TryGetValue(key, out field) || !(field is object[])) throw Error("output-invalid-request", "Expected an output path array.");
        object[] array = (object[])field;
        if (array.Length > 1024) throw Error("output-invalid-request", "Too many protected output sources.");
        return array.Select(item => Text(new Dictionary<string, object> { { "path", item } }, "path", 32768)).ToArray();
    }
    private static OutputUploadSpec Context(Dictionary<string, object> context)
    {
        Keys(context, new[] { "taskId", "epoch", "snapshotKey", "documentId", "side", "format", "byteLength", "byteVersion" });
        return new OutputUploadSpec { taskId = Text(context, "taskId", 128), epoch = (int)Number(context, "epoch", Int32.MaxValue), snapshotKey = Text(context, "snapshotKey", 128),
            documentId = Text(context, "documentId", 128), side = Text(context, "side", 128), format = Text(context, "format", 32), byteLength = Number(context, "byteLength", OutputArtifactStore.MaxArtifactBytes), byteVersion = Text(context, "byteVersion", 64) };
    }
}
