using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;

// The exclusive handle distinguishes a live writer from a stopped host. Each
// transition is flushed before proceeding. No document bodies enter the journal.
internal sealed class SaveRestartJournal : IDisposable
{
    private readonly FileStream stream;
    internal SaveRestartJournal(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        stream = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None);
        try { stream.WriteByte(1); stream.Flush(true); } catch { stream.Dispose(); throw; }
    }
    internal static string PathFor(string directory, string request, string host, string epoch, string owner, string digest)
    {
        foreach (var value in new[] { request, host, epoch, owner, digest })
            if (String.IsNullOrEmpty(value) || value.Length > 128 || value.IndexOf('\0') >= 0)
                throw new DocumentFileError("invalid-request", "Invalid interrupted save identity.");
        return Path.Combine(directory, "save-recovery", SaveReceiptLedger.ContentDigest(String.Join("\0", request, host, epoch, owner, digest)) + ".receipt");
    }
    internal void BeforeWrite() { stream.Position = 0; stream.WriteByte(2); stream.Flush(true); }
    internal void NotCommitted() { stream.Position = 0; stream.WriteByte(1); stream.SetLength(1); stream.Flush(true); }
    internal void Saved(DocumentFile doc)
    {
        stream.Position = 1;
        var writer = new BinaryWriter(stream, Encoding.UTF8, true);
        writer.Write(doc.filePath); writer.Write(doc.encoding); writer.Write(doc.fileVersion);
        writer.Write(SaveReceiptLedger.ContentDigest(doc.content)); writer.Flush(); stream.Flush(true);
        stream.Position = 0; stream.WriteByte(3); stream.Flush(true);
    }
    internal static string Inspect(string path, out string savedPath, out string encoding, out string version, out string digest)
    {
        savedPath = encoding = version = digest = null;
        try {
            using (var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.None)) {
                if (input.Length > 160 * 1024) return "unknown";
                int phase = input.ReadByte();
                if (phase == 1 && input.Length == 1) return "not-committed";
                if (phase != 3) return "unknown";
                var reader = new BinaryReader(input, Encoding.UTF8, true);
                savedPath = reader.ReadString(); encoding = reader.ReadString(); version = reader.ReadString(); digest = reader.ReadString();
                return input.Position == input.Length ? "saved" : "unknown";
            }
        } catch (IOException error) {
            int code = error.HResult & 0xffff;
            return code == 32 || code == 33 ? "active" : "unknown";
        } catch (UnauthorizedAccessException) { return "unknown"; } catch (FormatException) { return "unknown"; }
    }
    internal static void Forget(string path)
    {
        try { File.Delete(path); } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }
    internal static DocumentFile VerifySavedFile(string path, string encoding, string version, string digest)
    {
        try {
            var doc = DocumentFiles.Read(path, encoding);
            return doc.fileVersion == version && SaveReceiptLedger.ContentDigest(doc.content) == digest ? doc : null;
        } catch (IOException) { return null; } catch (UnauthorizedAccessException) { return null; }
    }
    public void Dispose() { stream.Dispose(); }
}

// Host-memory evidence of an ORIGINAL ordinary save. This is deliberately not a
// retry API, a source-catalog claim, or evidence obtained by inspecting a file.
// Callers must validate the live source epoch before exposing Query/Acknowledge.
internal sealed class SaveReceiptLedger
{
    internal const int DefaultCapacity = 128, DefaultRememberedRequests = 65536;
    // Native paths are at most 32768 UTF-16 code units; digests, native error
    // codes/outcomes and encoding names have fixed small representations. Reserve
    // the worst terminal metadata before accepting I/O, rather than discovering
    // a full ledger after the save. No document body is retained in this budget.
    internal const int ReservedMetadataBytesPerReceipt = 320 * 1024;
    internal const int DefaultMetadataBudgetBytes = DefaultCapacity * ReservedMetadataBytesPerReceipt;
    internal const int MaxErrorCharacters = 8192;
    private readonly object gate = new object();
    private readonly string hostSessionId;
    private readonly int capacity, rememberedCapacity, metadataBudget;
    private readonly Dictionary<string, SaveReceiptSnapshot> receipts = new Dictionary<string, SaveReceiptSnapshot>(StringComparer.Ordinal);
    // An acknowledged request must never become a new write when replayed.
    // This set is bounded too: exhaustion refuses new saves, never evicts IDs.
    private readonly HashSet<string> acceptedIds = new HashSet<string>(StringComparer.Ordinal);

    internal SaveReceiptLedger(string hostSessionId, int capacity = DefaultCapacity,
        int rememberedCapacity = DefaultRememberedRequests, int metadataBudgetBytes = DefaultMetadataBudgetBytes)
    {
        RequireIdentity(hostSessionId, "host session");
        if (capacity < 1 || rememberedCapacity < 1 || metadataBudgetBytes < ReservedMetadataBytesPerReceipt)
            throw new ArgumentOutOfRangeException("capacity", "A receipt and its terminal metadata must fit before I/O is accepted.");
        this.hostSessionId = hostSessionId;
        this.capacity = capacity;
        this.rememberedCapacity = rememberedCapacity;
        metadataBudget = metadataBudgetBytes;
    }

    internal SaveReceiptSnapshot Begin(string originalRequestId, string host, string frontendEpoch,
        string ownerId, string submittedContentDigest)
    {
        RequireIdentity(originalRequestId, "original request"); RequireIdentity(host, "host session");
        RequireIdentity(frontendEpoch, "frontend epoch"); RequireIdentity(ownerId, "document owner");
        if (host != hostSessionId) throw Error("save-receipt-identity", "The save belongs to another host session.");
        if (!IsDigest(submittedContentDigest)) throw Error("invalid-request", "A lowercase SHA-256 content digest is required.");
        lock (gate) {
            if (acceptedIds.Contains(originalRequestId)) throw Error("save-receipt-duplicate", "The original save request ID was already accepted.");
            if (receipts.Count >= capacity || receipts.Count >= metadataBudget / ReservedMetadataBytesPerReceipt || acceptedIds.Count >= rememberedCapacity)
                throw Error("save-receipt-full", "Save receipt capacity is full; no new save was accepted.");
            var receipt = new SaveReceiptSnapshot(originalRequestId, host, frontendEpoch, ownerId,
                "in-flight", submittedContentDigest, null, null, null, null, null, false, null, null, null, null);
            acceptedIds.Add(originalRequestId);
            receipts.Add(originalRequestId, receipt);
            return receipt;
        }
    }

    internal SaveReceiptSnapshot Query(string originalRequestId, string host, string frontendEpoch, string ownerId)
    {
        lock (gate) {
            SaveReceiptSnapshot receipt;
            if (Find(originalRequestId, host, frontendEpoch, ownerId, out receipt)) return receipt;
            // Unknown is not a terminal failure and never means "not written".
            return new SaveReceiptSnapshot(originalRequestId, host, frontendEpoch, ownerId,
                "unknown", null, null, null, null, null, null, false, null, null, null, null);
        }
    }

    // Only call after the original I/O has terminated AND these exact native
    // result/ticket values are available. Record before sending file-result.
    internal SaveReceiptSnapshot CompleteSuccess(string originalRequestId, string host, string frontendEpoch,
        string ownerId, DocumentFile document, NativeSourceTicket ticket)
    {
        if (document == null || document.content == null) throw new ArgumentNullException("document");
        SaveReceiptSource source = CaptureSource(ticket, frontendEpoch, ownerId, true);
        if (!String.Equals(document.filePath, source.path, StringComparison.OrdinalIgnoreCase))
            throw Error("save-receipt-identity", "The saved document and reserved source ticket differ.");
        string savedDigest = ContentDigest(document.content);
        var result = new SaveReceiptDocument(document, source, host);
        lock (gate) {
            SaveReceiptSnapshot current = RequireInFlight(originalRequestId, host, frontendEpoch, ownerId);
            var receipt = new SaveReceiptSnapshot(originalRequestId, host, frontendEpoch, ownerId,
                "terminal", current.submittedContentDigest, savedDigest, true, result, source, null, false, null, null, null, null);
            receipts[originalRequestId] = receipt;
            return receipt;
        }
    }

    // Preserve the native failure's outcome verbatim, including null/unknown.
    // A source ticket here is evidence of a reservation, not write success.
    internal SaveReceiptSnapshot CompleteFailure(string originalRequestId, string host, string frontendEpoch,
        string ownerId, string code, string message, string recoveryPath = null, string outputPath = null,
        string outputOutcome = null, NativeSourceTicket ticket = null)
    {
        SaveReceiptSource source = CaptureSource(ticket, frontendEpoch, ownerId, false);
        bool truncated = message != null && message.Length > MaxErrorCharacters;
        string detail = truncated ? message.Substring(0, MaxErrorCharacters) : message;
        lock (gate) {
            SaveReceiptSnapshot current = RequireInFlight(originalRequestId, host, frontendEpoch, ownerId);
            var receipt = new SaveReceiptSnapshot(originalRequestId, host, frontendEpoch, ownerId,
                "terminal", current.submittedContentDigest, null, false, null, source, code, truncated,
                detail, recoveryPath, outputPath, outputOutcome);
            receipts[originalRequestId] = receipt;
            return receipt;
        }
    }

    // The caller acknowledges only after accepting the exact terminal result in
    // durable frontend state. Never acknowledge an in-flight or unknown write.
    internal bool Acknowledge(string originalRequestId, string host, string frontendEpoch, string ownerId)
    {
        lock (gate) {
            SaveReceiptSnapshot current;
            if (!Find(originalRequestId, host, frontendEpoch, ownerId, out current) || current.state != "terminal") return false;
            return receipts.Remove(originalRequestId);
        }
    }

    // Bounded encoding buffers avoid allocating another full-document byte[]
    // for large save snapshots. The UTF-8 digest includes any literal U+FEFF.
    internal static string ContentDigest(string content)
    {
        if (content == null) throw new ArgumentNullException("content");
        using (SHA256 hash = SHA256.Create()) {
            Encoder encoder = new UTF8Encoding(false, true).GetEncoder();
            char[] characters = new char[4096]; byte[] bytes = new byte[16384];
            for (int offset = 0; offset < content.Length; ) {
                int length = Math.Min(characters.Length, content.Length - offset);
                content.CopyTo(offset, characters, 0, length); offset += length;
                int count = encoder.GetBytes(characters, 0, length, bytes, 0, offset == content.Length);
                hash.TransformBlock(bytes, 0, count, bytes, 0);
            }
            hash.TransformFinalBlock(bytes, 0, 0);
            return BitConverter.ToString(hash.Hash).Replace("-", "").ToLowerInvariant();
        }
    }

    private bool Find(string requestId, string host, string epoch, string owner, out SaveReceiptSnapshot receipt)
    {
        receipt = null;
        return host == hostSessionId && requestId != null && receipts.TryGetValue(requestId, out receipt)
            && receipt.hostSessionId == host && receipt.frontendEpoch == epoch && receipt.ownerId == owner;
    }
    private SaveReceiptSnapshot RequireInFlight(string requestId, string host, string epoch, string owner)
    {
        SaveReceiptSnapshot receipt;
        if (!Find(requestId, host, epoch, owner, out receipt)) throw Error("save-receipt-identity", "The original save receipt is unavailable for this identity.");
        if (receipt.state != "in-flight") throw Error("save-receipt-terminal", "The original save already has a terminal receipt.");
        return receipt;
    }
    private static SaveReceiptSource CaptureSource(NativeSourceTicket ticket, string epoch, string owner, bool required)
    {
        if (ticket == null) {
            if (required) throw new ArgumentNullException("ticket");
            return null;
        }
        if (String.IsNullOrEmpty(ticket.token) || String.IsNullOrEmpty(ticket.ownerId) || String.IsNullOrEmpty(ticket.path)
            || ticket.epoch != epoch || ticket.documentOwner != owner)
            throw Error("save-receipt-identity", "The source ticket does not belong to the original save identity.");
        return new SaveReceiptSource(ticket);
    }
    private static void RequireIdentity(string value, string name)
    {
        if (String.IsNullOrEmpty(value) || value.Length > 128) throw Error("invalid-request", "Invalid " + name + " identity.");
    }
    private static bool IsDigest(string value)
    {
        if (value == null || value.Length != 64) return false;
        foreach (char c in value) if (!(c >= '0' && c <= '9') && !(c >= 'a' && c <= 'f')) return false;
        return true;
    }
    private static DocumentFileError Error(string code, string message) { return new DocumentFileError(code, message); }
}

// Immutable snapshots keep mutable DocumentFile/NativeSourceTicket DTOs and the
// document content out of the ledger. Public getters are the wire contract.
internal sealed class SaveReceiptSnapshot
{
    public string originalRequestId { get; private set; }
    public string hostSessionId { get; private set; }
    public string frontendEpoch { get; private set; }
    public string ownerId { get; private set; }
    public string state { get; private set; }
    public string submittedContentDigest { get; private set; }
    public string savedContentDigest { get; private set; }
    public bool? ok { get; private set; }
    public SaveReceiptDocument result { get; private set; }
    public SaveReceiptSource source { get; private set; }
    public string code { get; private set; }
    public bool errorTruncated { get; private set; }
    public string error { get; private set; }
    public string recoveryPath { get; private set; }
    public string outputPath { get; private set; }
    public string outputOutcome { get; private set; }
    internal SaveReceiptSnapshot(string request, string host, string epoch, string owner, string state,
        string submittedDigest, string savedDigest, bool? ok, SaveReceiptDocument result, SaveReceiptSource source,
        string code, bool truncated, string error, string recovery, string output, string outcome)
    {
        originalRequestId = request; hostSessionId = host; frontendEpoch = epoch; ownerId = owner;
        this.state = state; submittedContentDigest = submittedDigest; savedContentDigest = savedDigest;
        this.ok = ok; this.result = result; this.source = source; this.code = code; errorTruncated = truncated;
        this.error = error; recoveryPath = recovery; outputPath = output; outputOutcome = outcome;
    }
}

internal sealed class SaveReceiptDocument
{
    public string name { get; private set; }
    public string filePath { get; private set; }
    public string assetRoot { get; private set; }
    public string fileVersion { get; private set; }
    public string encoding { get; private set; }
    public string lineEnding { get; private set; }
    public string fileKind { get; private set; }
    public string recoveryPath { get; private set; }
    public string sourceToken { get; private set; }
    public string sourceEpoch { get; private set; }
    public string sourceOwner { get; private set; }
    public string sourceHostSessionId { get; private set; }
    internal SaveReceiptDocument(DocumentFile document, SaveReceiptSource source, string host)
    {
        name = document.name; filePath = document.filePath; assetRoot = document.assetRoot;
        fileVersion = document.fileVersion; encoding = document.encoding; lineEnding = document.lineEnding;
        fileKind = document.fileKind; recoveryPath = document.recoveryPath;
        sourceToken = source.token; sourceEpoch = source.epoch; sourceOwner = source.ownerId; sourceHostSessionId = host;
    }
}

internal sealed class SaveReceiptSource
{
    public string token { get; private set; }
    public string epoch { get; private set; }
    public string path { get; private set; }
    public string ownerId { get; private set; }
    public string documentOwner { get; private set; }
    internal SaveReceiptSource(NativeSourceTicket source)
    { token = source.token; epoch = source.epoch; path = source.path; ownerId = source.ownerId; documentOwner = source.documentOwner; }
}
